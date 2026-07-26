import { useState, useEffect, useRef, useCallback } from "react";
import type { ScanResult, ChainBalance, WalletAddresses } from "./scanner";
import { generateWallet, walletFromMnemonic, checkAllChains } from "./scanner";
import { CHAINS } from "./chains";

const STORAGE_KEY = "seed_scanner_v2";
const MAX_RESULTS = 500;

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

function makeEmptyResult(
  mnemonic: string,
  evmAddress: string,
  solAddress: string,
  btcSegwit: string
): ScanResult {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mnemonic,
    address: evmAddress,
    timestamp: Date.now(),
    funded: false,
    checking: true,
    balances: CHAINS.map((chain) => ({
      chain,
      address: chain.type === "evm" ? evmAddress : chain.type === "solana" ? solAddress : btcSegwit,
      balance: "...",
      raw: "0",
      funded: false,
    })),
  };
}

function trimResults(results: ScanResult[]): ScanResult[] {
  return results.length > MAX_RESULTS ? results.slice(0, MAX_RESULTS) : results;
}

function finalizePendingResults(results: ScanResult[]): ScanResult[] {
  return results.map((r) => {
    if (!r.checking) return r;
    const balances = r.balances.map((b) =>
      b.balance === "..." ? { ...b, balance: "0.0", raw: "0", funded: false } : b
    );
    return { ...r, balances, checking: false, funded: balances.some((b) => b.funded) };
  });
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

  const scanAbortRef        = useRef<AbortController | null>(null);
  const manualAbortRef      = useRef<AbortController | null>(null);
  const scanLoopRef         = useRef(false);
  const pendingRpcRef       = useRef(0);
  const attemptsRef         = useRef(0);
  const fundedRef           = useRef(0);
  const fundedResultIdsRef  = useRef(new Set<string>());
  const scanStartRef        = useRef(0);
  const scanGenerationRef   = useRef(0);
  const concurrencyRef      = useRef(concurrency);
  const stopAfterAttemptsRef = useRef(stopAfterAttempts);
  const stopWhenFundedRef   = useRef(stopWhenFunded);

  useEffect(() => { concurrencyRef.current = concurrency; }, [concurrency]);
  useEffect(() => { stopAfterAttemptsRef.current = stopAfterAttempts; }, [stopAfterAttempts]);
  useEffect(() => { stopWhenFundedRef.current = stopWhenFunded; }, [stopWhenFunded]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat }));
  }, [batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat]);

  const updateActivity = useCallback(() => {
    const active = scanLoopRef.current || pendingRpcRef.current > 0;
    setIsScanning(active);
    if (!active) {
      setAttemptsPerSec(0);
      setStatus((prev) => (prev === "scanning" ? "idle" : prev));
    }
  }, []);

  const shouldStop = useCallback(() => {
    if (stopAfterAttemptsRef.current !== "" && attemptsRef.current >= stopAfterAttemptsRef.current) return true;
    if (stopWhenFundedRef.current !== "" && fundedRef.current >= stopWhenFundedRef.current) return true;
    return false;
  }, []);

  const applyBalanceUpdate = useCallback((
    id: string,
    balance: ChainBalance,
    signal: AbortSignal,
    generation: number
  ) => {
    if (signal.aborted || generation !== scanGenerationRef.current) return;
    setResults((prev) => prev.map((r) => {
      if (r.id !== id) return r;
      const newBalances = r.balances.map((b) =>
        b.chain.id === balance.chain.id ? balance : b
      );
      const allDone = newBalances.every((b) => b.balance !== "...");
      const funded = newBalances.some((b) => b.funded);
      if (funded && !fundedResultIdsRef.current.has(id)) {
        fundedResultIdsRef.current.add(id);
        fundedRef.current += 1;
        setFundedCount(fundedRef.current);
      }
      return { ...r, balances: newBalances, funded, checking: !allDone };
    }));
  }, []);

  const acquireRpcSlot = useCallback(async (signal: AbortSignal): Promise<boolean> => {
    while (!signal.aborted) {
      if (pendingRpcRef.current < concurrencyRef.current) {
        pendingRpcRef.current += 1;
        updateActivity();
        return true;
      }
      await new Promise<void>((r) => setTimeout(r, 50));
    }
    return false;
  }, [updateActivity]);

  const releaseRpcSlot = useCallback((generation: number) => {
    if (generation !== scanGenerationRef.current) return;
    pendingRpcRef.current = Math.max(0, pendingRpcRef.current - 1);
    updateActivity();
  }, [updateActivity]);

  const invalidateScanSession = useCallback(() => {
    scanGenerationRef.current += 1;
    pendingRpcRef.current = 0;
  }, []);

  const spawnScanAsync = useCallback(async (
    signal: AbortSignal,
    wallet?: WalletAddresses & { mnemonic: string }
  ): Promise<ScanResult | null> => {
    if (signal.aborted || shouldStop()) return null;

    const acquired = await acquireRpcSlot(signal);
    if (!acquired || signal.aborted || shouldStop()) return null;

    const w = wallet ?? generateWallet();
    const entry = makeEmptyResult(w.mnemonic, w.evmAddress, w.solAddress, w.btcSegwit);
    const id = entry.id;
    const generation = scanGenerationRef.current;

    attemptsRef.current += 1;
    setAttempts(attemptsRef.current);
    setResults((prev) => trimResults([entry, ...prev]));

    try {
      await checkAllChains(
        { evmAddress: w.evmAddress, solAddress: w.solAddress, btcLegacy: w.btcLegacy, btcSegwit: w.btcSegwit },
        (balance) => applyBalanceUpdate(id, balance, signal, generation),
        signal
      );
    } finally {
      releaseRpcSlot(generation);
    }

    return entry;
  }, [acquireRpcSlot, applyBalanceUpdate, releaseRpcSlot, shouldStop]);

  // Attempts/sec ticker
  useEffect(() => {
    const id = setInterval(() => {
      const sessionActive = scanLoopRef.current || pendingRpcRef.current > 0;
      if (!sessionActive || !scanStartRef.current) return;
      const elapsed = (Date.now() - scanStartRef.current) / 1000;
      setAttemptsPerSec(elapsed > 0 ? attemptsRef.current / elapsed : 0);
    }, 500);
    return () => clearInterval(id);
  }, []);

  // Abort in-flight scans on unmount
  useEffect(() => {
    return () => {
      scanAbortRef.current?.abort();
      manualAbortRef.current?.abort();
    };
  }, []);

  const stopScan = useCallback(() => {
    scanAbortRef.current?.abort();
    scanLoopRef.current = false;
    invalidateScanSession();
    setResults((prev) => finalizePendingResults(prev));
    setStatus("stopped");
    setIsScanning(false);
    setAttemptsPerSec(0);
  }, [invalidateScanSession]);

  const beginScanSession = useCallback(() => {
    scanAbortRef.current?.abort();
    invalidateScanSession();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    return controller;
  }, [invalidateScanSession]);

  const checkBatch = useCallback(async () => {
    if (scanLoopRef.current || pendingRpcRef.current > 0) return;

    const controller = beginScanSession();
    scanLoopRef.current = true;
    scanStartRef.current = Date.now();
    setStatus("scanning");
    updateActivity();

    const tasks: Promise<ScanResult | null>[] = [];
    for (let i = 0; i < batchSize; i++) {
      if (controller.signal.aborted || shouldStop()) break;
      tasks.push(spawnScanAsync(controller.signal));
      await new Promise<void>((r) => setTimeout(r, 0));
    }

    scanLoopRef.current = false;
    await Promise.allSettled(tasks);

    if (!controller.signal.aborted) {
      setStatus(pendingRpcRef.current > 0 ? "scanning" : "idle");
    }
    updateActivity();
  }, [batchSize, beginScanSession, spawnScanAsync, shouldStop, updateActivity]);

  const startAutoScan = useCallback(async () => {
    if (scanLoopRef.current || pendingRpcRef.current > 0) return;

    const controller = beginScanSession();
    scanLoopRef.current = true;
    scanStartRef.current = Date.now();
    setStatus("scanning");
    updateActivity();

    await new Promise<void>((r) => setTimeout(r, 0));

    while (!controller.signal.aborted && !shouldStop()) {
      for (let i = 0; i < batchSize; i++) {
        if (controller.signal.aborted || shouldStop()) break;
        void spawnScanAsync(controller.signal);
        await new Promise<void>((r) => setTimeout(r, 50));
      }
      if (controller.signal.aborted || shouldStop()) break;
      await new Promise<void>((r) => setTimeout(r, 100));
    }

    scanLoopRef.current = false;
    if (!controller.signal.aborted) setStatus("stopped");
    updateActivity();
  }, [batchSize, beginScanSession, spawnScanAsync, shouldStop, updateActivity]);

  const reset = useCallback(() => {
    scanAbortRef.current?.abort();
    manualAbortRef.current?.abort();
    scanLoopRef.current = false;
    invalidateScanSession();
    attemptsRef.current = 0;
    fundedRef.current = 0;
    fundedResultIdsRef.current.clear();
    scanStartRef.current = 0;
    setResults([]);
    setAttempts(0);
    setFundedCount(0);
    setAttemptsPerSec(0);
    setIsScanning(false);
    setStatus("idle");
  }, [invalidateScanSession]);

  const checkManual = useCallback(async (mnemonic: string) => {
    const wallet = walletFromMnemonic(mnemonic);
    if (!wallet) return null;

    manualAbortRef.current?.abort();
    const controller = new AbortController();
    manualAbortRef.current = controller;

    return spawnScanAsync(controller.signal, wallet);
  }, [spawnScanAsync]);

  const filteredResults = results
    .filter((r) => {
      if (fundedOnly && !r.funded) return false;
      if (filterChain !== "all" && !r.balances.some((b) => b.chain.name === filterChain)) return false;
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
