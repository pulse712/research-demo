import { useState, useEffect, useRef, useCallback } from "react";
import type { ScanResult } from "./scanner";
import { generateWallet, checkAddress, walletFromMnemonic } from "./scanner";

const STORAGE_KEY = "seed_scanner_state";

interface PersistedState {
  batchSize: number;
  concurrency: number;
  stopAfterAttempts: number | "";
  stopWhenFunded: number | "";
  exportFormat: "csv" | "json";
}

function loadPersistedState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { batchSize: 1, concurrency: 7, stopAfterAttempts: "", stopWhenFunded: "", exportFormat: "csv" };
}

function savePersistedState(s: PersistedState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
}

export function useStore() {
  const persisted = loadPersistedState();

  const [results, setResults]           = useState<ScanResult[]>([]);
  const [attempts, setAttempts]         = useState(0);
  const [fundedCount, setFundedCount]   = useState(0);
  const [attemptsPerSec, setAttemptsPerSec] = useState(0);
  const [isScanning, setIsScanning]     = useState(false);
  const [status, setStatus]             = useState<"idle" | "scanning" | "stopped">("idle");

  const [batchSize, setBatchSize]       = useState(persisted.batchSize);
  const [concurrency, setConcurrency]   = useState(Math.min(persisted.concurrency, 7));
  const [stopAfterAttempts, setStopAfterAttempts] = useState<number | "">(persisted.stopAfterAttempts);
  const [stopWhenFunded, setStopWhenFunded]       = useState<number | "">(persisted.stopWhenFunded);
  const [exportFormat, setExportFormat] = useState<"csv" | "json">(persisted.exportFormat);

  const [filterChain, setFilterChain]   = useState("all");
  const [sortNewest, setSortNewest]     = useState(true);
  const [fundedOnly, setFundedOnly]     = useState(false);

  // Refs — survive re-renders without stale closure issues
  const abortRef      = useRef<AbortController | null>(null);
  const isScanningRef = useRef(false);
  const attemptsRef   = useRef(0);
  const fundedRef     = useRef(0);
  const scanStartRef  = useRef(0);

  useEffect(() => {
    savePersistedState({ batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat });
  }, [batchSize, concurrency, stopAfterAttempts, stopWhenFunded, exportFormat]);

  // Attempts/sec ticker
  useEffect(() => {
    const id = setInterval(() => {
      if (!isScanningRef.current) return;
      const elapsed = (Date.now() - scanStartRef.current) / 1000;
      setAttemptsPerSec(elapsed > 0 ? attemptsRef.current / elapsed : 0);
    }, 500);
    return () => clearInterval(id);
  }, []);

  const addResult = useCallback((r: ScanResult) => {
    setResults(prev => [r, ...prev]);
    attemptsRef.current += 1;
    setAttempts(attemptsRef.current);
    if (r.funded) {
      fundedRef.current += 1;
      setFundedCount(fundedRef.current);
    }
  }, []);

  /** Scan a single wallet and record the result */
  const scanOne = useCallback(async (signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return false;
    // Yield to browser so UI stays responsive
    await new Promise<void>(r => setTimeout(r, 0));
    if (signal.aborted) return false;

    const { mnemonic, evmAddress, solAddress, btcAddress } = generateWallet();
    const result = await checkAddress(
      mnemonic,
      { evmAddress, solAddress, btcAddress },
      concurrency,
      signal
    );
    if (!result) return false; // aborted
    addResult(result);
    return true;
  }, [concurrency, addResult]);

  const stopScan = useCallback(() => {
    abortRef.current?.abort();
    isScanningRef.current = false;
    setIsScanning(false);
    setStatus("stopped");
    setAttemptsPerSec(0);
  }, []);

  const checkBatch = useCallback(async () => {
    if (isScanningRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    isScanningRef.current = true;
    setIsScanning(true);
    setStatus("scanning");

    for (let i = 0; i < batchSize; i++) {
      if (controller.signal.aborted) break;
      await scanOne(controller.signal);
    }

    isScanningRef.current = false;
    setIsScanning(false);
    setStatus("idle");
  }, [batchSize, scanOne]);

  const startAutoScan = useCallback(async () => {
    if (isScanningRef.current) return;

    const controller = new AbortController();
    abortRef.current = controller;
    isScanningRef.current = true;
    scanStartRef.current = Date.now();
    setIsScanning(true);
    setStatus("scanning");

    // Yield once immediately so button renders "Stop" before work starts
    await new Promise<void>(r => setTimeout(r, 0));

    while (!controller.signal.aborted) {
      for (let i = 0; i < batchSize; i++) {
        if (controller.signal.aborted) break;
        await scanOne(controller.signal);
      }
      if (controller.signal.aborted) break;

      const hitAttempts = stopAfterAttempts !== "" && attemptsRef.current >= stopAfterAttempts;
      const hitFunded   = stopWhenFunded    !== "" && fundedRef.current    >= stopWhenFunded;
      if (hitAttempts || hitFunded) break;
    }

    isScanningRef.current = false;
    setIsScanning(false);
    setStatus("stopped");
    setAttemptsPerSec(0);
  }, [batchSize, stopAfterAttempts, stopWhenFunded, scanOne]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    isScanningRef.current = false;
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
    const result = await checkAddress(mnemonic, wallet, concurrency, controller.signal);
    if (result) addResult(result);
    return result;
  }, [concurrency, addResult]);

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
    attempts,
    fundedCount,
    attemptsPerSec,
    isScanning,
    status,
    batchSize,      setBatchSize,
    concurrency,    setConcurrency,
    stopAfterAttempts, setStopAfterAttempts,
    stopWhenFunded,    setStopWhenFunded,
    exportFormat,   setExportFormat,
    filterChain,    setFilterChain,
    sortNewest,     setSortNewest,
    fundedOnly,     setFundedOnly,
    checkBatch,
    startAutoScan,
    stopScan,
    reset,
    checkManual,
  };
}
