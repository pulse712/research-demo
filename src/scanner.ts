import * as bip39 from "bip39";
import { ethers } from "ethers";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { Connection, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { ECPairFactory } from "ecpair";
import { CHAINS } from "./chains";
import type { Chain } from "./chains";

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

const RPC_TIMEOUT_MS = 8000;

const evmProviders = new Map<string, ethers.providers.JsonRpcProvider>();
const solConnections = new Map<string, Connection>();

export interface ScanResult {
  id: string;
  mnemonic: string;
  address: string;
  timestamp: number;
  balances: ChainBalance[];
  funded: boolean;
  checking: boolean;
}

export interface ChainBalance {
  chain: Chain;
  address: string;
  balance: string;
  raw: string;
  funded: boolean;
}

export interface WalletAddresses {
  evmAddress: string;
  solAddress: string;
  btcLegacy: string;
  btcSegwit: string;
}

// ─── Address derivation ────────────────────────────────────────────────────

export function deriveEvmAddress(mnemonic: string): string {
  return ethers.Wallet.fromMnemonic(mnemonic).address;
}

export function deriveSolanaAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/501'/0'/0'");
  if (!child.publicKey) throw new Error("No Solana pubkey");
  return new PublicKey(child.publicKey).toBase58();
}

export function deriveBtcLegacyAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/0'/0'/0/0");
  if (!child.privateKey) throw new Error("No BTC privkey");
  const kp = ECPair.fromPrivateKey(Buffer.from(child.privateKey));
  const { address } = bitcoin.payments.p2pkh({ pubkey: Buffer.from(kp.publicKey) });
  if (!address) throw new Error("No BTC legacy address");
  return address;
}

export function deriveBtcSegwitAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/84'/0'/0'/0/0");
  if (!child.publicKey) throw new Error("No BTC privkey");
  const { address } = bitcoin.payments.p2wpkh({ pubkey: Buffer.from(child.publicKey) });
  if (!address) throw new Error("No BTC segwit address");
  return address;
}

/** Generate wallet — fast, synchronous, no network */
export function generateWallet() {
  const mnemonic = bip39.generateMnemonic(128);
  return {
    mnemonic,
    evmAddress: deriveEvmAddress(mnemonic),
    solAddress: deriveSolanaAddress(mnemonic),
    btcLegacy: deriveBtcLegacyAddress(mnemonic),
    btcSegwit: deriveBtcSegwitAddress(mnemonic),
  };
}

export function walletFromMnemonic(mnemonic: string): (WalletAddresses & { mnemonic: string }) | null {
  try {
    if (!bip39.validateMnemonic(mnemonic.trim())) return null;
    const m = mnemonic.trim();
    return {
      mnemonic: m,
      evmAddress: deriveEvmAddress(m),
      solAddress: deriveSolanaAddress(m),
      btcLegacy: deriveBtcLegacyAddress(m),
      btcSegwit: deriveBtcSegwitAddress(m),
    };
  } catch { return null; }
}

// ─── RPC balance checks ─────────────────────────────────────────────────────

function raceTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

function getEvmProvider(rpc: string): ethers.providers.JsonRpcProvider {
  let provider = evmProviders.get(rpc);
  if (!provider) {
    provider = new ethers.providers.JsonRpcProvider(rpc);
    evmProviders.set(rpc, provider);
  }
  return provider;
}

function getSolConnection(rpc: string): Connection {
  let connection = solConnections.get(rpc);
  if (!connection) {
    connection = new Connection(rpc, "confirmed");
    solConnections.set(rpc, connection);
  }
  return connection;
}

async function checkEvmBalance(address: string, chain: Chain): Promise<ChainBalance> {
  try {
    const provider = getEvmProvider(chain.rpc);
    const raw = await raceTimeout(provider.getBalance(address), RPC_TIMEOUT_MS);
    const balance = ethers.utils.formatEther(raw);
    return { chain, address, balance, raw: raw.toString(), funded: raw.gt(0) };
  } catch {
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkSolanaBalance(address: string, chain: Chain): Promise<ChainBalance> {
  try {
    const connection = getSolConnection(chain.rpc);
    const lamports = await raceTimeout(
      connection.getBalance(new PublicKey(address)),
      RPC_TIMEOUT_MS
    );
    return {
      chain, address,
      balance: (lamports / LAMPORTS_PER_SOL).toFixed(9),
      raw: lamports.toString(),
      funded: lamports > 0,
    };
  } catch {
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function fetchBtcSatoshis(address: string, chain: Chain, signal: AbortSignal): Promise<number> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal.addEventListener("abort", onAbort);
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(`${chain.rpc}/address/${address}`, { signal: controller.signal });
    if (!res.ok) throw new Error("bad response");
    const data = await res.json();
    return (data.chain_stats?.funded_txo_sum ?? 0) - (data.chain_stats?.spent_txo_sum ?? 0);
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function checkBtcBalance(
  legacy: string,
  segwit: string,
  chain: Chain,
  signal: AbortSignal
): Promise<ChainBalance> {
  try {
    const [legacySat, segwitSat] = await Promise.all([
      fetchBtcSatoshis(legacy, chain, signal),
      fetchBtcSatoshis(segwit, chain, signal),
    ]);
    const satoshis = legacySat + segwitSat;
    return {
      chain,
      address: segwit,
      balance: (satoshis / 1e8).toFixed(8),
      raw: satoshis.toString(),
      funded: satoshis > 0,
    };
  } catch {
    return { chain, address: segwit, balance: "0.0", raw: "0", funded: false };
  }
}

/** Check all chains — returns results as they come in via callback */
export async function checkAllChains(
  addresses: WalletAddresses,
  onBalance: (b: ChainBalance) => void,
  signal: AbortSignal
): Promise<void> {
  const checks = CHAINS.map(async (chain) => {
    if (signal.aborted) return;
    let result: ChainBalance;
    if (chain.type === "evm") {
      result = await checkEvmBalance(addresses.evmAddress, chain);
    } else if (chain.type === "solana") {
      result = await checkSolanaBalance(addresses.solAddress, chain);
    } else {
      result = await checkBtcBalance(addresses.btcLegacy, addresses.btcSegwit, chain, signal);
    }
    if (!signal.aborted) onBalance(result);
  });
  await Promise.allSettled(checks);
}
