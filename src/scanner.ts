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

export interface ScanResult {
  id: string;
  mnemonic: string;
  address: string;
  timestamp: number;
  balances: ChainBalance[];
  funded: boolean;
  checking: boolean; // true while RPC calls are in flight
}

export interface ChainBalance {
  chain: Chain;
  address: string;
  balance: string;
  raw: string;
  funded: boolean;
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

export function deriveBtcAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const child = HDKey.fromMasterSeed(seed).derive("m/44'/0'/0'/0/0");
  if (!child.privateKey) throw new Error("No BTC privkey");
  const kp = ECPair.fromPrivateKey(Buffer.from(child.privateKey));
  const { address } = bitcoin.payments.p2pkh({ pubkey: Buffer.from(kp.publicKey) });
  if (!address) throw new Error("No BTC address");
  return address;
}

/** Generate wallet — fast, synchronous, no network */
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
  } catch { return null; }
}

// ─── RPC balance checks (best-effort, non-blocking) ───────────────────────

function raceTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}

async function checkEvmBalance(address: string, chain: Chain): Promise<ChainBalance> {
  try {
    const provider = new ethers.providers.JsonRpcProvider(chain.rpc);
    const raw = await raceTimeout(provider.getBalance(address), RPC_TIMEOUT_MS);
    const balance = ethers.utils.formatEther(raw);
    return { chain, address, balance, raw: raw.toString(), funded: raw.gt(0) };
  } catch {
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkSolanaBalance(address: string, chain: Chain): Promise<ChainBalance> {
  try {
    const connection = new Connection(chain.rpc, "confirmed");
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

async function checkBtcBalance(address: string, chain: Chain): Promise<ChainBalance> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
    const res = await fetch(`${chain.rpc}/address/${address}`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error("bad response");
    const data = await res.json();
    const satoshis: number =
      (data.chain_stats?.funded_txo_sum ?? 0) - (data.chain_stats?.spent_txo_sum ?? 0);
    return {
      chain, address,
      balance: (satoshis / 1e8).toFixed(8),
      raw: satoshis.toString(),
      funded: satoshis > 0,
    };
  } catch {
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

/** Check all chains — returns results as they come in via callback */
export async function checkAllChains(
  addresses: { evmAddress: string; solAddress: string; btcAddress: string },
  onBalance: (b: ChainBalance) => void,
  signal: AbortSignal
): Promise<void> {
  const checks = CHAINS.map(async (chain) => {
    if (signal.aborted) return;
    let result: ChainBalance;
    if (chain.type === "evm")     result = await checkEvmBalance(addresses.evmAddress, chain);
    else if (chain.type === "solana") result = await checkSolanaBalance(addresses.solAddress, chain);
    else result = await checkBtcBalance(addresses.btcAddress, chain);
    if (!signal.aborted) onBalance(result);
  });
  await Promise.allSettled(checks);
}
