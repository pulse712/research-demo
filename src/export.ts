import type { ScanResult } from "./scanner";

export function exportCSV(results: ScanResult[]): void {
  const chainNames = ["Ethereum", "BNB Chain", "Polygon", "Avalanche", "Arbitrum", "Solana", "Bitcoin"];
  const header = ["evm_address", "btc_address", "sol_address", "mnemonic", "timestamp",
    ...chainNames.map(c => `${c}_balance`), "funded"];
  const rows = results.map((r) => {
    const evmAddr = r.balances.find(b => b.chain.type === "evm")?.address ?? "";
    const btcAddr = r.balances.find(b => b.chain.type === "bitcoin")?.address ?? "";
    const solAddr = r.balances.find(b => b.chain.type === "solana")?.address ?? "";
    const balances = chainNames.map((name) => {
      const b = r.balances.find((b) => b.chain.name === name);
      return b ? b.balance : "0.0";
    });
    return [evmAddr, btcAddr, solAddr, r.mnemonic, new Date(r.timestamp).toISOString(), ...balances, r.funded].join(",");
  });
  const csv = [header.join(","), ...rows].join("\n");
  downloadFile(csv, "seed-scan-results.csv", "text/csv");
}

export function exportJSON(results: ScanResult[]): void {
  const data = results.map((r) => ({
    evm_address: r.balances.find(b => b.chain.type === "evm")?.address ?? r.address,
    btc_address: r.balances.find(b => b.chain.type === "bitcoin")?.address ?? "",
    sol_address: r.balances.find(b => b.chain.type === "solana")?.address ?? "",
    mnemonic: r.mnemonic,
    timestamp: new Date(r.timestamp).toISOString(),
    funded: r.funded,
    balances: r.balances.map((b) => ({
      chain: b.chain.name,
      symbol: b.chain.symbol,
      address: b.address,
      balance: b.balance,
      funded: b.funded,
    })),
  }));
  downloadFile(JSON.stringify(data, null, 2), "seed-scan-results.json", "application/json");
}

function downloadFile(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
