import { useState, useEffect, useRef, useCallback } from "react";
import type { ScanResult, ChainBalance } from "./scanner";
import { generateWallet, walletFromMnemonic, checkAllChains } from "./scanner";
import { CHAINS } from "./chains";

const STORAGE_KEY = "seed_scanner_v2";

interface PersistedState {
  batchSize: number;
  concurrency: number;
  stopAfterAttempts: number | "";
  stopWhenFunded: number | "";
  exportFormat: "csv" | "json";
}

function loadState(): PersistedState {
  try { const r = localStorage.getItem(STORAGE_KEY); if (r) return JSON.parse(r); } catch {}
  return { batchSize: 1, concurrency: 7, stopAfterAttempts: "", stopWhenFunded: "", exportFormat: "csv" };
}

function makeEmptyResult(mnemonic: string, evmAddress: string, solAddress: string, btcAddress: string): ScanResult {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mnemonic,
    address: evmAddress,
    timestamp: Date.now(),
    funded: false,
    checking: true,
    balances: CHAINS.map(chain => ({
      chain,
      address: chain.type === "evm" ? evmAddress : chain.type === "solana" ? solAddress : btcAddress,
      balance: "...",
      raw: "0",
      funded: false,
    })),
  };
}

export function useStore() {
  const persisted = loadState();

  const [results, setResults]                 = useState<ScanResult[]>([]);
  const [attempts, setAttempts]               = useState(0);
  const [fundedCount, setFundedCount]         = useState(0);
  const [attemptsPerSec, setAttemptsPerSec]   = useState(0);
  const [isScanning, setIsScanning]           = useState(false);
  const [status, setStatus]                   = useState<"idle" | "scanning" | "stopped">("idle");

  const [batchSize, setBatchSize]             = useState(persisted.batchSize);
  const [concurrency, setConcurrency]         = useState(Math.min(persisted.concurrency, 7));
  const [stopAfterAttempts, setStopAfterAttempts] = useState<number | "">(persisted.stopAfterAttempts);
  const [stopWhenFunded, setStopWhenFunded]       = useState<number | "">(persisted.stopWhenFunded);
  const [exportFormat, setExportFormat]       = useState<"csv" | "json">(persisted.exportFormat);

  const [filterChain, setFilterChain]         = useState("all");
  const [sortNewest, setSortNewest]           = useState(true);
  const [fundedOnly, setFundedOnly]           = useState(false);

  const abortRef      = useRef<AbortController | null>(null);
  const isScanRef     = useRef(false);
  const attemptsRef   = useRef(0);
  const fundedRef     = useRef(0);
  const scanStartRef  = useRef(0);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat }));
  }, [batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat]);

  // Attempts/sec ticker
  useEffect(() => {
    const id = setInterval(() => {
      if (!isScanRef.current || !scanStartRef.current) return;
      const elapsed = (Date.now() - scanStartRef.current) / 1000;
      setAttemptsPerSec(elapsed > 0 ? attemptsRef.current / elapsed : 0);
    }, 500);
    return () => clearInterval(id);
  }, []);

  /**
   * Step 1: generate wallet instantly → add to results with "checking" state → counter++
   * Step 2: fire off RPC checks in background → update balances as they arrive
   */
  const spawnScan = useCallback((signal: AbortSignal) => {
    if (signal.aborted) return;

    // ── Step 1: instant ──────────────────────────────────────────
    const { mnemonic, evmAddress, solAddress, btcAddress } = generateWallet();
    const entry = makeEmptyResult(mnemonic, evmAddress, solAddress, btcAddress);
    const id = entry.id;

    attemptsRef.current += 1;
    setAttempts(attemptsRef.current);
    setResults(prev => [entry, ...prev]);

    // ── Step 2: background RPC ───────────────────────────────────
    checkAllChains(
      { evmAddress, solAddress, btcAddress },
      (balance: ChainBalance) => {
        if (signal.aborted) return;
        setResults(prev => prev.map(r => {
          if (r.id !== id) return r;
          const newBalances = r.balances.map(b =>
            b.chain.id === balance.chain.id ? balance : b
          );
          const allDone = newBalances.every(b => b.balance !== "...");
          const funded = newBalances.some(b => b.funded);
          if (funded && !r.funded) {
            fundedRef.current += 1;
            setFundedCount(fundedRef.current);
          }
          return { ...r, balances: newBalances, funded, checking: !allDone };
        }));
      },
      signal
    );
  }, []);

  const stopScan = useCallback(() => {
    abortRef.current?.abort();
    isScanRef.current = false;
    setIsScanning(false);
    setStatus("stopped");
    setAttemptsPerSec(0);
  }, []);

  const checkBatch = useCallback(async () => {
    if (isScanRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    isScanRef.current = true;
    setIsScanning(true);
    setStatus("scanning");

    for (let i = 0; i < batchSize; i++) {
      if (controller.signal.aborted) break;
      spawnScan(controller.signal);
      await new Promise<void>(r => setTimeout(r, 0)); // yield between each
    }

    isScanRef.current = false;
    setIsScanning(false);
    setStatus("idle");
  }, [batchSize, spawnScan]);

  const startAutoScan = useCallback(async () => {
    if (isScanRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    isScanRef.current = true;
    scanStartRef.current = Date.now();
    setIsScanning(true);
    setStatus("scanning");

    // yield so UI renders "Stop" button before loop starts
    await new Promise<void>(r => setTimeout(r, 0));

    while (!controller.signal.aborted) {
      for (let i = 0; i < batchSize; i++) {
        if (controller.signal.aborted) break;
        spawnScan(controller.signal);
        await new Promise<void>(r => setTimeout(r, 50)); // 50ms between spawns
      }
      if (controller.signal.aborted) break;

      // Check stop conditions
      if (stopAfterAttempts !== "" && attemptsRef.current >= stopAfterAttempts) break;
      if (stopWhenFunded    !== "" && fundedRef.current    >= stopWhenFunded)    break;

      // Small pause between batches
      await new Promise<void>(r => setTimeout(r, 100));
    }

    isScanRef.current = false;
    setIsScanning(false);
    setStatus("stopped");
    setAttemptsPerSec(0);
  }, [batchSize, stopAfterAttempts, stopWhenFunded, spawnScan]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    isScanRef.current = false;
    attemptsRef.current = 0;
    fundedRef.current = 0;
    scanStartRef.current = 0;
    setResults([]);
    setAttempts(0);
    setFundedCount(0);
    setAttemptsPerSec(0);
    setIsScanning(false);
    setStatus("idle");
  }, []);

  const checkManual = useCallback(async (mnemonic: string) => {
    const wallet = walletFromMnemonic(mnemonic);
    if (!wallet) return null;
    const controller = new AbortController();
    abortRef.current = controller;
    const entry = makeEmptyResult(mnemonic, wallet.evmAddress, wallet.solAddress, wallet.btcAddress);
    attemptsRef.current += 1;
    setAttempts(attemptsRef.current);
    setResults(prev => [entry, ...prev]);
    const id = entry.id;
    await checkAllChains(
      wallet,
      (balance: ChainBalance) => {
        setResults(prev => prev.map(r => {
          if (r.id !== id) return r;
          const newBalances = r.balances.map(b => b.chain.id === balance.chain.id ? balance : b);
          const allDone = newBalances.every(b => b.balance !== "...");
          const funded = newBalances.some(b => b.funded);
          if (funded && !r.funded) { fundedRef.current += 1; setFundedCount(fundedRef.current); }
          return { ...r, balances: newBalances, funded, checking: !allDone };
        }));
      },
      controller.signal
    );
    return entry;
  }, []);

  const filteredResults = results
    .filter(r => {
      if (fundedOnly && !r.funded) return false;
      if (filterChain !== "all" && !r.balances.some(b => b.chain.name === filterChain)) return false;
      return true;
    })
    .sort((a, b) => sortNewest ? b.timestamp - a.timestamp : a.timestamp - b.timestamp);

  return {
    results: filteredResults,
    allResults: results,
    attempts, fundedCount, attemptsPerSec,
    isScanning, status,
    batchSize, setBatchSize,
    concurrency, setConcurrency,
    stopAfterAttempts, setStopAfterAttempts,
    stopWhenFunded, setStopWhenFunded,
    exportFormat, setExportFormat,
    filterChain, setFilterChain,
    sortNewest, setSortNewest,
    fundedOnly, setFundedOnly,
    checkBatch, startAutoScan, stopScan, reset, checkManual,
  };
}
