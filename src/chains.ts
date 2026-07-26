export type ChainType = "evm" | "solana" | "bitcoin";

export interface Chain {
  id: string;
  name: string;
  symbol: string;
  type: ChainType;
  rpc: string;
}

export const CHAINS: Chain[] = [
  // EVM chains
  {
    id: "eth",
    name: "Ethereum",
    symbol: "ETH",
    type: "evm",
    rpc: "https://eth.llamarpc.com",
  },
  {
    id: "bnb",
    name: "BNB Chain",
    symbol: "BNB",
    type: "evm",
    rpc: "https://bsc-dataseed.binance.org",
  },
  {
    id: "matic",
    name: "Polygon",
    symbol: "MATIC",
    type: "evm",
    rpc: "https://polygon-rpc.com",
  },
  {
    id: "avax",
    name: "Avalanche",
    symbol: "AVAX",
    type: "evm",
    rpc: "https://api.avax.network/ext/bc/C/rpc",
  },
  {
    id: "arb",
    name: "Arbitrum",
    symbol: "ETH",
    type: "evm",
    rpc: "https://arb1.arbitrum.io/rpc",
  },
  // Solana
  {
    id: "sol",
    name: "Solana",
    symbol: "SOL",
    type: "solana",
    rpc: "https://api.mainnet-beta.solana.com",
  },
  // Bitcoin
  {
    id: "btc",
    name: "Bitcoin",
    symbol: "BTC",
    type: "bitcoin",
    rpc: "https://blockstream.info/api",
  },
];
