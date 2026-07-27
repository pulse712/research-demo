import { useState, useEffect } from "react";
import { useStore } from "./useStore";
import { exportCSV, exportJSON } from "./export";
import { CHAINS } from "./chains";
import "./App.css";

/** Live scan indicator — shows the real seed currently being checked */
function ScanningIndicator({
  isScanning,
  latestSeed,
}: {
  isScanning: boolean;
  latestSeed: string | null;
}) {
  const [dotCount, setDotCount] = useState(1);

  useEffect(() => {
    if (!isScanning) return;
    const dotTimer = setInterval(() => setDotCount((d) => (d % 3) + 1), 500);
    return () => clearInterval(dotTimer);
  }, [isScanning]);

  if (!isScanning) return null;

  return (
    <div className="scanning-indicator">
      <div className="scanning-header">
        <span className="scanning-pulse" />
        <span className="scanning-title">Scanning{".".repeat(dotCount)}</span>
      </div>
      <div className="scanning-seed-label">Latest seed checked</div>
      <div className="scanning-seed">
        {latestSeed ?? "Generating first seed…"}
      </div>
      <div className="scanning-chains">
        {CHAINS.map((c, i) => (
          <div key={c.id} className="scanning-chain-row">
            <span className="scanning-chain-name">{c.name}</span>
            <span className="scanning-chain-spinner" style={{ animationDelay: `${i * 0.15}s` }}>⟳</span>
            <span className="scanning-chain-status">checking{".".repeat(dotCount)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Per-chain accent colors for the dot indicator */
function chainColor(id: string): string {
  const map: Record<string, string> = {
    eth:  "#627eea",
    bnb:  "#f3ba2f",
    matic:"#8247e5",
    avax: "#e84142",
    arb:  "#28a0f0",
    sol:  "#9945ff",
    btc:  "#f7931a",
  };
  return map[id] ?? "#475569";
}

export default function App() {
  const store = useStore();
  const [manualSeed, setManualSeed] = useState("");
  const [manualChecking, setManualChecking] = useState(false);
  const [manualError, setManualError] = useState("");
  const [customBatch, setCustomBatch] = useState(100);
  const [telegramTesting, setTelegramTesting] = useState(false);
  async function handleManualCheck() {
    setManualError("");
    if (!manualSeed.trim()) return;
    setManualChecking(true);
    const result = await store.checkManual(manualSeed);
    setManualChecking(false);
    if (!result) setManualError("Invalid mnemonic phrase.");
  }

  function handleExport(format: "csv" | "json") {
    if (format === "csv") exportCSV(store.allResults);
    else exportJSON(store.allResults);
  }

  async function handleTelegramTest() {
    setTelegramTesting(true);
    await store.testTelegram();
    setTelegramTesting(false);
  }

  const statusColor =
    store.status === "scanning" ? "#22c55e" :
    store.status === "stopped" ? "#f59e0b" : "#6b7280";

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-title">
          <span className="header-icon">🔍</span>
          <h1>Research-Demo</h1>
          <span className="header-badge">Educational key-space demo</span>
        </div>
        <div className="stats-bar">
          <div className="stat">
            <span className="stat-label">Status</span>
            <span className="stat-value" style={{ color: statusColor, textTransform: "capitalize" }}>
              {store.status}
            </span>
          </div>
          <div className="stat">
            <span className="stat-label">Attempts</span>
            <span className="stat-value">{store.attempts.toLocaleString()}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Funded found</span>
            <span className="stat-value funded">{store.fundedCount}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Attempts / sec</span>
            <span className="stat-value">{store.attemptsPerSec.toFixed(2)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Chains</span>
            <span className="stat-value">{CHAINS.length}</span>
          </div>
        </div>
      </header>

      <div className="main-grid">
        {/* LEFT PANEL — Controls */}
        <aside className="controls-panel">
          <section className="card">
            <h2>⚙️ Generate</h2>

            <div className="field-row">
              <label>Batch size</label>
              <div className="batch-buttons">
                {[1, 10, 50].map((n) => (
                  <button key={n} className={`btn-sm ${store.batchSize === n ? "active" : ""}`}
                    onClick={() => store.setBatchSize(n)}>+{n}</button>
                ))}
                <button className={`btn-sm ${store.batchSize === 100 ? "active" : ""}`}
                  onClick={() => store.setBatchSize(100)}>100</button>
                <div className="custom-batch">
                  <input type="number" min={1} max={500} value={customBatch}
                    onChange={(e) => setCustomBatch(Math.max(1, +e.target.value))} />
                  <button className="btn-sm" onClick={() => store.setBatchSize(customBatch)}>
                    +{customBatch}
                  </button>
                </div>
              </div>
              <p className="hint">Current batch: <strong>{store.batchSize}</strong></p>
            </div>

            <div className="field-row">
              <label>Concurrency (parallel checks)</label>
              <input type="range" min={1} max={7} value={store.concurrency}
                onChange={(e) => store.setConcurrency(+e.target.value)} />
              <span className="range-val">{store.concurrency}</span>
              <p className="hint">Max seeds checked in parallel (1–7). Higher = faster but more likely to hit RPC rate-limits.</p>
            </div>

            <div className="field-row">
              <label>Stop after attempts</label>
              <input type="number" min={1} placeholder="Leave empty = indefinite"
                value={store.stopAfterAttempts}
                onChange={(e) => store.setStopAfterAttempts(e.target.value === "" ? "" : +e.target.value)} />
            </div>

            <div className="field-row">
              <label>Stop when funded reaches</label>
              <input type="number" min={1} placeholder="Leave empty = indefinite"
                value={store.stopWhenFunded}
                onChange={(e) => store.setStopWhenFunded(e.target.value === "" ? "" : +e.target.value)} />
            </div>

            <div className="field-row">
              <label>Export format</label>
              <div className="toggle-group">
                {(["csv", "json"] as const).map((f) => (
                  <button key={f} className={`btn-sm ${store.exportFormat === f ? "active" : ""}`}
                    onClick={() => store.setExportFormat(f)}>{f.toUpperCase()}</button>
                ))}
              </div>
            </div>

            <div className="action-buttons">
              <button className="btn btn-primary" onClick={store.checkBatch} disabled={store.isScanning}>
                Check batch
              </button>
              {!store.isScanning ? (
                <button className="btn btn-success" onClick={store.startAutoScan}>
                  Auto-scan
                </button>
              ) : (
                <button className="btn btn-danger" onClick={store.stopScan}>
                  Stop
                </button>
              )}
              <button className="btn btn-secondary" onClick={store.reset}>
                Reset
              </button>
            </div>

            <div className="export-row">
              <button className="btn btn-outline" onClick={() => handleExport("csv")}
                disabled={store.allResults.length === 0}>
                Export CSV
              </button>
              <button className="btn btn-outline" onClick={() => handleExport("json")}
                disabled={store.allResults.length === 0}>
                Export JSON
              </button>
            </div>
          </section>

          {/* Telegram notifications */}
          <section className="card">
            <h2>📬 Telegram alerts</h2>

            <div className="field-row">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={store.telegramEnabled}
                  onChange={(e) => store.setTelegramEnabled(e.target.checked)}
                />
                Enable Telegram notifications
              </label>
            </div>

            <div className="field-row">
              <label>Bot token</label>
              <input
                type="password"
                placeholder="123456789:ABCdefGHI..."
                value={store.telegramBotToken}
                onChange={(e) => store.setTelegramBotToken(e.target.value)}
                autoComplete="off"
              />
            </div>

            <div className="field-row">
              <label>Chat ID</label>
              <input
                type="text"
                placeholder="e.g. 123456789 or -100..."
                value={store.telegramChatId}
                onChange={(e) => store.setTelegramChatId(e.target.value)}
              />
              <p className="hint">Message your bot, then open <code>api.telegram.org/bot&lt;token&gt;/getUpdates</code> to find your chat ID.</p>
            </div>

            <div className="field-row">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={store.telegramPeriodicReports}
                  onChange={(e) => store.setTelegramPeriodicReports(e.target.checked)}
                />
                Send scan summary every minute
              </label>
            </div>

            {store.telegramPeriodicReports && (
              <div className="field-row">
                <label>Report interval (seconds)</label>
                <input
                  type="number"
                  min={30}
                  max={3600}
                  value={store.telegramReportIntervalSec}
                  onChange={(e) => store.setTelegramReportIntervalSec(Math.max(30, +e.target.value || 60))}
                />
                <p className="hint">Default: 60 seconds (1 minute). Sends stats + recent scan results automatically.</p>
              </div>
            )}

            <div className="field-row">
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={store.telegramNotifyFunded}
                  onChange={(e) => store.setTelegramNotifyFunded(e.target.checked)}
                />
                Instant alert when a funded wallet is found
              </label>
            </div>

            <div className="action-buttons">
              <button
                className="btn btn-primary"
                onClick={handleTelegramTest}
                disabled={telegramTesting || !store.telegramBotToken.trim() || !store.telegramChatId.trim()}
              >
                {telegramTesting ? "Sending…" : "Send test message"}
              </button>
              <button
                className="btn btn-outline"
                onClick={store.sendPeriodicReport}
                disabled={!store.telegramBotToken.trim() || !store.telegramChatId.trim()}
              >
                Send report now
              </button>
            </div>

            {store.telegramStatus && (
              <p className={store.telegramStatus.startsWith("Test message") ? "hint success" : "error"}>
                {store.telegramStatus}
              </p>
            )}

            <p className="hint warning">⚠️ Keep this browser tab open while scanning. Reports run on a timer in the app. Run via <code>npm run dev</code> (proxy required).</p>
          </section>

          {/* Manual check */}
          <section className="card">
            <h2>🔑 Check existing seed phrase</h2>
            <textarea
              rows={3}
              placeholder="Enter 12 or 24 word mnemonic..."
              value={manualSeed}
              onChange={(e) => setManualSeed(e.target.value)}
            />
            {manualError && <p className="error">{manualError}</p>}
            <div className="action-buttons">
              <button className="btn btn-primary" onClick={handleManualCheck}
                disabled={manualChecking || !manualSeed.trim()}>
                {manualChecking ? "Checking…" : "Check across all chains"}
              </button>
              <button className="btn btn-secondary" onClick={() => { setManualSeed(""); setManualError(""); }}>
                Clear
              </button>
            </div>
            <p className="hint warning">⚠️ Processed locally in your browser. Never paste a seed holding real funds.</p>
          </section>

          {/* Key space info */}
          <section className="card keyspace">
            <h2>🌌 The 2²⁵⁶ key space</h2>
            <p>Every Ethereum private key is one of <strong>2²⁵⁶</strong> possibilities. That's:</p>
            <div className="keyspace-num">
              115,792,089,237,316,195,423,570,985,008,687,907,853,<br />
              269,984,665,640,564,039,457,584,007,913,129,639,936
            </div>
            <div className="keyspace-compare">
              <div><span>Total keys</span><strong>2²⁵⁶ ≈ 1.16 × 10⁷⁷</strong></div>
              <div><span>Atoms in universe</span><strong>≈ 10⁸⁰</strong></div>
              {store.attemptsPerSec > 0 && (
                <div>
                  <span>Time to scan all keys at current rate</span>
                  <strong>∞ (heat death of universe)</strong>
                </div>
              )}
            </div>
          </section>
        </aside>

        {/* RIGHT PANEL — Results */}
        <main className="results-panel">
          <section className="card">
            <div className="results-header">
              <h2>📊 Results</h2>
              <div className="results-count">
                {store.results.length}/{store.allResults.length}
              </div>
              <div className="scanned-count">
                🔎 <strong>{store.attempts.toLocaleString()}</strong> seeds scanned
              </div>
              <div className="filters">
                <select value={store.filterChain} onChange={(e) => store.setFilterChain(e.target.value)}>
                  <option value="all">All chains</option>
                  {CHAINS.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                </select>
                <button className={`btn-sm ${store.sortNewest ? "active" : ""}`}
                  onClick={() => store.setSortNewest(!store.sortNewest)}>
                  Sort: {store.sortNewest ? "Newest" : "Oldest"}
                </button>
                <button className={`btn-sm ${store.fundedOnly ? "active funded-btn" : ""}`}
                  onClick={() => store.setFundedOnly(!store.fundedOnly)}>
                  Funded only
                </button>
              </div>
            </div>

            <div className="results-summary">
              <div className="summary-item">
                <span className="summary-num">{store.attempts.toLocaleString()}</span>
                <span className="summary-label">Seeds Created</span>
              </div>
              <div className="summary-divider" />
              <div className="summary-item">
                <span className="summary-num">{store.allResults.length.toLocaleString()}</span>
                <span className="summary-label">Checked</span>
              </div>
              <div className="summary-divider" />
              <div className="summary-item funded-summary">
                <span className="summary-num">{store.fundedCount.toLocaleString()}</span>
                <span className="summary-label">Funded</span>
              </div>
              <div className="summary-divider" />
              <div className="summary-item">
                <span className="summary-num">{store.attemptsPerSec.toFixed(2)}</span>
                <span className="summary-label">Seeds / sec</span>
              </div>
            </div>

            <div className="results-list">
              <ScanningIndicator
                isScanning={store.isScanning}
                latestSeed={store.allResults[0]?.mnemonic ?? null}
              />
              {store.results.length === 0 ? (
                <div className="empty-state">
                  {store.isScanning
                    ? "" /* indicator already shown above */
                    : store.allResults.length === 0
                    ? "No seeds yet. Start scanning or check a seed manually."
                    : "No results match your filters."}
                </div>
              ) : (
                store.results.map((r) => (
                  <div key={r.id} className={`result-card ${r.funded ? "funded" : ""}`}>

                    {/* ── Top row: index, time, funded badge ── */}
                    <div className="result-top">
                      <span className="result-time">
                        {new Date(r.timestamp).toLocaleTimeString()}
                      </span>
                      {r.funded
                        ? <span className="funded-badge">💰 FUNDED</span>
                        : <span className="empty-badge">○ empty</span>
                      }
                    </div>

                    {/* ── Seed phrase ── */}
                    <div className="result-seed-label">Seed phrase</div>
                    <div className="result-seed">{r.mnemonic}</div>

                    {/* ── Chain balance table ── */}
                    <table className="result-table">
                      <thead>
                        <tr>
                          <th>Chain</th>
                          <th>Address</th>
                          <th className="col-amount">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.balances.map((b) => (
                          <tr key={b.chain.id} className={b.funded ? "row-funded" : ""}>
                            <td className="col-chain">
                              <span className="chain-dot" style={{ background: chainColor(b.chain.id) }} />
                              {b.chain.name}
                            </td>
                            <td className="col-addr" title={b.address}>
                              {b.address
                                ? `${b.address.slice(0, 8)}…${b.address.slice(-6)}`
                                : "—"}
                            </td>
                            <td className="col-amount">
                              {b.balance === "..." ? (
                                <span className="amount-checking">checking…</span>
                              ) : (
                                <>
                                  <span className={b.funded ? "amount-funded" : "amount-zero"}>
                                    {parseFloat(b.balance).toFixed(b.chain.symbol === "BTC" ? 8 : 6)}
                                  </span>
                                  <span className="amount-symbol"> {b.chain.symbol}</span>
                                </>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))
              )}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
