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

const RPC_TIMEOUT_MS = 5000; // 5s max per chain request

export interface ScanResult {
  id: string;
  mnemonic: string;
  address: string;
  timestamp: number;
  balances: ChainBalance[];
  funded: boolean;
}

export interface ChainBalance {
  chain: Chain;
  address: string;
  balance: string;
  raw: string;
  funded: boolean;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Rejects after ms — used to race against slow RPCs */
function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) =>
    setTimeout(() => reject(new Error("timeout")), ms)
  );
}

/** Returns a promise that rejects when signal fires */
function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")), { once: true }
    );
  });
}

// ─── Address derivation ────────────────────────────────────────────────────

function deriveEvmAddress(mnemonic: string): string {
  return ethers.Wallet.fromMnemonic(mnemonic).address;
}

function deriveSolanaAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/501'/0'/0'");
  if (!child.publicKey) throw new Error("No Solana pubkey");
  return new PublicKey(child.publicKey).toBase58();
}

function deriveBtcAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/0'/0'/0/0");
  if (!child.privateKey) throw new Error("No BTC privkey");
  const kp = ECPair.fromPrivateKey(Buffer.from(child.privateKey));
  const { address } = bitcoin.payments.p2pkh({ pubkey: Buffer.from(kp.publicKey) });
  if (!address) throw new Error("No BTC address");
  return address;
}

// ─── Balance checks ────────────────────────────────────────────────────────

async function checkEvmBalance(address: string, chain: Chain, signal: AbortSignal): Promise<ChainBalance> {
  try {
    const provider = new ethers.providers.JsonRpcProvider({ url: chain.rpc, timeout: RPC_TIMEOUT_MS });
    const raw = await Promise.race([
      provider.getBalance(address),
      timeout(RPC_TIMEOUT_MS),
      abortPromise(signal),
    ]);
    const balance = ethers.utils.formatEther(raw);
    return { chain, address, balance, raw: raw.toString(), funded: raw.gt(0) };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkSolanaBalance(address: string, chain: Chain, signal: AbortSignal): Promise<ChainBalance> {
  try {
    const connection = new Connection(chain.rpc, { commitment: "confirmed", confirmTransactionInitialTimeout: RPC_TIMEOUT_MS });
    const lamports = await Promise.race([
      connection.getBalance(new PublicKey(address)),
      timeout(RPC_TIMEOUT_MS),
      abortPromise(signal),
    ]);
    const balance = (lamports / LAMPORTS_PER_SOL).toFixed(9);
    return { chain, address, balance, raw: lamports.toString(), funded: lamports > 0 };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkBtcBalance(address: string, chain: Chain, signal: AbortSignal): Promise<ChainBalance> {
  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), RPC_TIMEOUT_MS);
    // Combine caller signal + timeout signal
    signal.addEventListener("abort", () => ac.abort(), { once: true });
    const res = await fetch(`${chain.rpc}/address/${address}`, { signal: ac.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error("RPC error");
    const data = await res.json();
    const satoshis: number =
      (data.chain_stats?.funded_txo_sum ?? 0) - (data.chain_stats?.spent_txo_sum ?? 0);
    const balance = (satoshis / 1e8).toFixed(8);
    return { chain, address, balance, raw: satoshis.toString(), funded: satoshis > 0 };
  } catch (e) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

// ─── Public API ────────────────────────────────────────────────────────────

export function generateWallet() {
  const mnemonic = bip39.generateMnemonic(128);
  return {
    mnemonic,
    evmAddress: deriveEvmAddress(mnemonic),
    solAddress: deriveSolanaAddress(mnemonic),
    btcAddress: deriveBtcAddress(mnemonic),
  };
}

export function walletFromMnemonic(mnemonic: string) {
  try {
    if (!bip39.validateMnemonic(mnemonic.trim())) return null;
    const m = mnemonic.trim();
    return {
      evmAddress: deriveEvmAddress(m),
      solAddress: deriveSolanaAddress(m),
      btcAddress: deriveBtcAddress(m),
    };
  } catch {
    return null;
  }
}

export async function checkAddress(
  mnemonic: string,
  addresses: { evmAddress: string; solAddress: string; btcAddress: string },
  concurrency = 7,
  signal: AbortSignal
): Promise<ScanResult | null> {
  if (signal.aborted) return null;

  const tasks = CHAINS.map((chain) => async (): Promise<ChainBalance> => {
    if (chain.type === "evm")     return checkEvmBalance(addresses.evmAddress, chain, signal);
    if (chain.type === "solana")  return checkSolanaBalance(addresses.solAddress, chain, signal);
    if (chain.type === "bitcoin") return checkBtcBalance(addresses.btcAddress, chain, signal);
    return { chain, address: "", balance: "0.0", raw: "0", funded: false };
  });

  const balances: ChainBalance[] = [];
  for (let i = 0; i < tasks.length; i += concurrency) {
    if (signal.aborted) return null;
    try {
      const chunk = await Promise.all(tasks.slice(i, i + concurrency).map(t => t()));
      balances.push(...chunk);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return null;
      throw e;
    }
  }

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mnemonic,
    address: addresses.evmAddress,
    timestamp: Date.now(),
    balances,
    funded: balances.some(b => b.funded),
  };
}
