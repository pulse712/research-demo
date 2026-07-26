import { useState, useEffect, useRef, useCallback, startTransition } from "react";
import type { ScanResult } from "./scanner";
import { generateWallet, checkAddress, walletFromMnemonic } from "./scanner";

/** Yield to the browser event loop — prevents blocking INP */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof scheduler !== "undefined" && "yield" in scheduler) {
      // Use Scheduler API if available (Chrome 115+)
      (scheduler as { yield: () => Promise<void> }).yield().then(resolve);
    } else {
      setTimeout(resolve, 0);
    }
  });
}


const STORAGE_KEY = "seed_scanner_state";

interface PersistedState {
  batchSize: number;
  concurrency: number;
  stopAfterAttempts: number | "";
  stopWhenFunded: number | "";
  autoExport: boolean;
  exportFormat: "csv" | "json";
}

function loadPersistedState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {
    batchSize: 1,
    concurrency: 3,
    stopAfterAttempts: "",
    stopWhenFunded: "",
    autoExport: false,
    exportFormat: "csv",
  };
}

function savePersistedState(state: PersistedState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function useStore() {
  const persisted = loadPersistedState();

  const [results, setResults] = useState<ScanResult[]>([]);
  const [attempts, setAttempts] = useState(0);
  const [fundedCount, setFundedCount] = useState(0);
  const [attemptsPerSec, setAttemptsPerSec] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [status, setStatus] = useState<"idle" | "scanning" | "stopped">("idle");

  const [batchSize, setBatchSize] = useState(persisted.batchSize);
  const [concurrency, setConcurrency] = useState(persisted.concurrency);
  const [stopAfterAttempts, setStopAfterAttempts] = useState<number | "">(persisted.stopAfterAttempts);
  const [stopWhenFunded, setStopWhenFunded] = useState<number | "">(persisted.stopWhenFunded);
  const [autoExport, setAutoExport] = useState(persisted.autoExport);
  const [exportFormat, setExportFormat] = useState<"csv" | "json">(persisted.exportFormat);

  // Filters
  const [filterChain, setFilterChain] = useState("all");
  const [filterToken, setFilterToken] = useState("all");
  const [sortNewest, setSortNewest] = useState(true);
  const [fundedOnly, setFundedOnly] = useState(false);

  const scanningRef = useRef(false);
  const attemptsRef = useRef(0);
  const fundedRef = useRef(0);
  const scanStartRef = useRef<number>(0);
  const totalAttemptsRef = useRef(0);

  // Persist settings on change
  useEffect(() => {
    savePersistedState({ batchSize, concurrency, stopAfterAttempts, stopWhenFunded, autoExport, exportFormat });
  }, [batchSize, concurrency, stopAfterAttempts, stopWhenFunded, autoExport, exportFormat]);

  // Attempts/sec ticker
  useEffect(() => {
    const interval = setInterval(() => {
      if (scanningRef.current && scanStartRef.current) {
        const elapsed = (Date.now() - scanStartRef.current) / 1000;
        setAttemptsPerSec(elapsed > 0 ? totalAttemptsRef.current / elapsed : 0);
      }
    }, 500);
    return () => clearInterval(interval);
  }, []);

  const addResult = useCallback((result: ScanResult) => {
    // Use startTransition so result renders don't block interaction paint
    startTransition(() => {
      setResults((prev) => [result, ...prev]);
    });
    attemptsRef.current += 1;
    totalAttemptsRef.current += 1;
    setAttempts(attemptsRef.current);
    if (result.funded) {
      fundedRef.current += 1;
      setFundedCount(fundedRef.current);
    }
  }, []);

  const runBatch = useCallback(async (size: number) => {
    // Process one wallet at a time, yielding between each to keep UI responsive
    for (let i = 0; i < size; i++) {
      if (!scanningRef.current && size > 1) break; // respect stop during auto-scan
      await yieldToMain(); // yield before each derivation so browser can paint
      const { mnemonic, evmAddress, solAddress, btcAddress } = generateWallet();
      const result = await checkAddress(mnemonic, { evmAddress, solAddress, btcAddress }, concurrency);
      addResult(result);
    }
  }, [concurrency, addResult]);

  const checkBatch = useCallback(async () => {
    setStatus("scanning");
    await runBatch(batchSize);
    setStatus("idle");
  }, [batchSize, runBatch]);

  const startAutoScan = useCallback(async () => {
    if (scanningRef.current) return;
    scanningRef.current = true;
    setIsScanning(true);
    setStatus("scanning");
    scanStartRef.current = Date.now();

    // Yield immediately so the button click paints before any work starts
    await yieldToMain();

    while (scanningRef.current) {
      await runBatch(batchSize);

      const shouldStopAttempts =
        stopAfterAttempts !== "" && attemptsRef.current >= stopAfterAttempts;
      const shouldStopFunded =
        stopWhenFunded !== "" && fundedRef.current >= stopWhenFunded;

      if (shouldStopAttempts || shouldStopFunded) {
        break;
      }
    }

    scanningRef.current = false;
    setIsScanning(false);
    setStatus("stopped");
    setAttemptsPerSec(0);
  }, [batchSize, stopAfterAttempts, stopWhenFunded, runBatch]);

  const stopScan = useCallback(() => {
    scanningRef.current = false;
  }, []);

  const reset = useCallback(() => {
    stopScan();
    setResults([]);
    setAttempts(0);
    setFundedCount(0);
    attemptsRef.current = 0;
    fundedRef.current = 0;
    totalAttemptsRef.current = 0;
    scanStartRef.current = 0;
    setAttemptsPerSec(0);
    setStatus("idle");
  }, [stopScan]);

  const checkManual = useCallback(async (mnemonic: string) => {
    const wallet = walletFromMnemonic(mnemonic);
    if (!wallet) return null;
    const result = await checkAddress(mnemonic, wallet, concurrency);
    addResult(result);
    return result;
  }, [concurrency, addResult]);

  // Filtered & sorted results
  const filteredResults = results
    .filter((r) => {
      if (fundedOnly && !r.funded) return false;
      if (filterChain !== "all") {
        const hasChain = r.balances.some((b) => b.chain.name === filterChain);
        if (!hasChain) return false;
      }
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
    batchSize, setBatchSize,
    concurrency, setConcurrency,
    stopAfterAttempts, setStopAfterAttempts,
    stopWhenFunded, setStopWhenFunded,
    autoExport, setAutoExport,
    exportFormat, setExportFormat,
    filterChain, setFilterChain,
    filterToken, setFilterToken,
    sortNewest, setSortNewest,
    fundedOnly, setFundedOnly,
    checkBatch,
    startAutoScan,
    stopScan,
    reset,
    checkManual,
  };
}
