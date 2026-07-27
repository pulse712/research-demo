import { useState, useEffect, useRef, useCallback } from "react";
import type { ScanResult, ChainBalance, WalletAddresses } from "./scanner";
import { generateWallet, walletFromMnemonic, checkAllChains } from "./scanner";
import { CHAINS } from "./chains";
import { sendTelegramMessage, formatFundedAlert, formatTestMessage, formatScanSummary } from "./telegram";

const STORAGE_KEY = "seed_scanner_v2";
const MAX_RESULTS = 500;

interface PersistedState {
  batchSize: number;
  concurrency: number;
  stopAfterAttempts: number | "";
  stopWhenFunded: number | "";
  exportFormat: "csv" | "json";
  telegramEnabled: boolean;
  telegramBotToken: string;
  telegramChatId: string;
  telegramNotifyFunded: boolean;
  telegramPeriodicReports: boolean;
  telegramReportIntervalSec: number;
}

function loadState(): PersistedState {
  try {
    const r = localStorage.getItem(STORAGE_KEY);
    if (r) {
      const parsed = JSON.parse(r) as Partial<PersistedState>;
      return {
        batchSize: parsed.batchSize ?? 1,
        concurrency: parsed.concurrency ?? 7,
        stopAfterAttempts: parsed.stopAfterAttempts ?? "",
        stopWhenFunded: parsed.stopWhenFunded ?? "",
        exportFormat: parsed.exportFormat ?? "csv",
        telegramEnabled: parsed.telegramEnabled ?? false,
        telegramBotToken: parsed.telegramBotToken ?? "",
        telegramChatId: parsed.telegramChatId ?? "",
        telegramNotifyFunded: parsed.telegramNotifyFunded ?? true,
        telegramPeriodicReports: parsed.telegramPeriodicReports ?? false,
        telegramReportIntervalSec: parsed.telegramReportIntervalSec ?? 60,
      };
    }
  } catch {}
  return {
    batchSize: 1,
    concurrency: 7,
    stopAfterAttempts: "",
    stopWhenFunded: "",
    exportFormat: "csv",
    telegramEnabled: false,
    telegramBotToken: "",
    telegramChatId: "",
    telegramNotifyFunded: true,
    telegramPeriodicReports: false,
    telegramReportIntervalSec: 60,
  };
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

  const [telegramEnabled, setTelegramEnabled] = useState(persisted.telegramEnabled);
  const [telegramBotToken, setTelegramBotToken] = useState(persisted.telegramBotToken);
  const [telegramChatId, setTelegramChatId]   = useState(persisted.telegramChatId);
  const [telegramNotifyFunded, setTelegramNotifyFunded] = useState(persisted.telegramNotifyFunded);
  const [telegramPeriodicReports, setTelegramPeriodicReports] = useState(persisted.telegramPeriodicReports);
  const [telegramReportIntervalSec, setTelegramReportIntervalSec] = useState(persisted.telegramReportIntervalSec);
  const [telegramStatus, setTelegramStatus]   = useState("");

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
  const telegramNotifiedIdsRef = useRef(new Set<string>());
  const lastReportAttemptsRef = useRef(0);
  const lastReportFundedRef = useRef(0);
  const resultsRef = useRef<ScanResult[]>([]);
  const attemptsPerSecRef = useRef(0);
  const statusRef = useRef(status);
  const scanStartRef        = useRef(0);
  const scanGenerationRef   = useRef(0);
  const concurrencyRef      = useRef(concurrency);
  const stopAfterAttemptsRef = useRef(stopAfterAttempts);
  const stopWhenFundedRef   = useRef(stopWhenFunded);
  const telegramRef = useRef({
    enabled: telegramEnabled,
    botToken: telegramBotToken,
    chatId: telegramChatId,
    notifyFunded: telegramNotifyFunded,
    periodicReports: telegramPeriodicReports,
  });

  useEffect(() => { resultsRef.current = results; }, [results]);
  useEffect(() => { attemptsPerSecRef.current = attemptsPerSec; }, [attemptsPerSec]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { concurrencyRef.current = concurrency; }, [concurrency]);
  useEffect(() => { stopAfterAttemptsRef.current = stopAfterAttempts; }, [stopAfterAttempts]);
  useEffect(() => { stopWhenFundedRef.current = stopWhenFunded; }, [stopWhenFunded]);

  useEffect(() => {
    telegramRef.current = {
      enabled: telegramEnabled,
      botToken: telegramBotToken,
      chatId: telegramChatId,
      notifyFunded: telegramNotifyFunded,
      periodicReports: telegramPeriodicReports,
    };
  }, [telegramEnabled, telegramBotToken, telegramChatId, telegramNotifyFunded, telegramPeriodicReports]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      batchSize,
      concurrency,
      stopAfterAttempts,
      stopWhenFunded,
      exportFormat,
      telegramEnabled,
      telegramBotToken,
      telegramChatId,
      telegramNotifyFunded,
      telegramPeriodicReports,
      telegramReportIntervalSec,
    }));
  }, [
    batchSize,
    concurrency,
    stopAfterAttempts,
    stopWhenFunded,
    exportFormat,
    telegramEnabled,
    telegramBotToken,
    telegramChatId,
    telegramNotifyFunded,
    telegramPeriodicReports,
    telegramReportIntervalSec,
  ]);

  const sendPeriodicReport = useCallback(() => {
    const tg = telegramRef.current;
    if (!tg.enabled || !tg.periodicReports || !tg.botToken.trim() || !tg.chatId.trim()) return;

    const attemptsDelta = attemptsRef.current - lastReportAttemptsRef.current;
    const fundedDelta = fundedRef.current - lastReportFundedRef.current;

    void sendTelegramMessage(
      { botToken: tg.botToken, chatId: tg.chatId },
      formatScanSummary({
        status: statusRef.current,
        attempts: attemptsRef.current,
        attemptsDelta,
        fundedCount: fundedRef.current,
        fundedDelta,
        attemptsPerSec: attemptsPerSecRef.current,
        recentResults: resultsRef.current.slice(0, 5),
      })
    ).then((res) => {
      if (!res.ok) setTelegramStatus(`Report failed: ${res.error}`);
    });

    lastReportAttemptsRef.current = attemptsRef.current;
    lastReportFundedRef.current = fundedRef.current;
  }, []);

  // Send scan summary to Telegram every N seconds while enabled
  useEffect(() => {
    if (!telegramEnabled || !telegramPeriodicReports) return;

    const intervalMs = Math.max(30, telegramReportIntervalSec) * 1000;
    const id = setInterval(sendPeriodicReport, intervalMs);
    return () => clearInterval(id);
  }, [telegramEnabled, telegramPeriodicReports, telegramReportIntervalSec, sendPeriodicReport]);

  const notifyTelegramFunded = useCallback((result: ScanResult) => {
    const tg = telegramRef.current;
    if (!tg.enabled || !tg.notifyFunded || telegramNotifiedIdsRef.current.has(result.id)) return;

    telegramNotifiedIdsRef.current.add(result.id);
    void sendTelegramMessage(
      { botToken: tg.botToken, chatId: tg.chatId },
      formatFundedAlert(result)
    ).then((res) => {
      if (!res.ok) setTelegramStatus(`Alert failed: ${res.error}`);
    });
  }, []);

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
      const updated = { ...r, balances: newBalances, funded, checking: !allDone };
      if (allDone && funded) notifyTelegramFunded(updated);
      return updated;
    }));
  }, [notifyTelegramFunded]);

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
    telegramNotifiedIdsRef.current.clear();
    lastReportAttemptsRef.current = 0;
    lastReportFundedRef.current = 0;
    scanStartRef.current = 0;
    setResults([]);
    setAttempts(0);
    setFundedCount(0);
    setAttemptsPerSec(0);
    setIsScanning(false);
    setStatus("idle");
  }, [invalidateScanSession]);

  const testTelegram = useCallback(async () => {
    setTelegramStatus("");
    const result = await sendTelegramMessage(
      { botToken: telegramBotToken, chatId: telegramChatId },
      formatTestMessage()
    );
    if (result.ok) {
      setTelegramStatus("Test message sent.");
    } else {
      setTelegramStatus(result.error);
    }
    return result.ok;
  }, [telegramBotToken, telegramChatId]);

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
    telegramEnabled, setTelegramEnabled,
    telegramBotToken, setTelegramBotToken,
    telegramChatId, setTelegramChatId,
    telegramNotifyFunded, setTelegramNotifyFunded,
    telegramPeriodicReports, setTelegramPeriodicReports,
    telegramReportIntervalSec, setTelegramReportIntervalSec,
    telegramStatus,
    testTelegram,
    sendPeriodicReport,
    filterChain, setFilterChain,
    sortNewest, setSortNewest,
    fundedOnly, setFundedOnly,
    checkBatch, startAutoScan, stopScan, reset, checkManual,
  };
}
