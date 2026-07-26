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

// Initialize bitcoinjs-lib ECC
bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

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

// ─── Address derivation ────────────────────────────────────────────────────

function deriveEvmAddress(mnemonic: string): string {
  const wallet = ethers.Wallet.fromMnemonic(mnemonic);
  return wallet.address;
}

function deriveSolanaAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const hdKey = HDKey.fromMasterSeed(seed);
  const child = hdKey.derive("m/44'/501'/0'/0'");
  if (!child.publicKey) throw new Error("Could not derive Solana public key");
  return new PublicKey(child.publicKey).toBase58();
}

function deriveBtcAddress(mnemonic: string): string {
  const seed = mnemonicToSeedSync(mnemonic);
  const hdKey = HDKey.fromMasterSeed(seed);
  const child = hdKey.derive("m/44'/0'/0'/0/0");
  if (!child.privateKey) throw new Error("Could not derive BTC private key");
  const keyPair = ECPair.fromPrivateKey(Buffer.from(child.privateKey));
  const { address } = bitcoin.payments.p2pkh({ pubkey: Buffer.from(keyPair.publicKey) });
  if (!address) throw new Error("Could not derive BTC address");
  return address;
}

// ─── Balance checks (all accept AbortSignal) ──────────────────────────────

async function checkEvmBalance(
  address: string,
  chain: Chain,
  signal: AbortSignal
): Promise<ChainBalance> {
  try {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const provider = new ethers.providers.JsonRpcProvider(chain.rpc);
    // Race the RPC call against an abort signal
    const raw = await Promise.race([
      provider.getBalance(address),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")), { once: true }
        );
      }),
    ]);
    const balance = ethers.utils.formatEther(raw);
    return { chain, address, balance, raw: raw.toString(), funded: raw.gt(0) };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkSolanaBalance(
  address: string,
  chain: Chain,
  signal: AbortSignal
): Promise<ChainBalance> {
  try {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const connection = new Connection(chain.rpc, "confirmed");
    const pubkey = new PublicKey(address);
    const lamports = await Promise.race([
      connection.getBalance(pubkey),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")), { once: true }
        );
      }),
    ]);
    const balance = (lamports / LAMPORTS_PER_SOL).toFixed(9);
    return { chain, address, balance, raw: lamports.toString(), funded: lamports > 0 };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

async function checkBtcBalance(
  address: string,
  chain: Chain,
  signal: AbortSignal
): Promise<ChainBalance> {
  try {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const res = await fetch(`${chain.rpc}/address/${address}`, { signal });
    if (!res.ok) throw new Error("RPC error");
    const data = await res.json();
    const satoshis: number =
      (data.chain_stats?.funded_txo_sum ?? 0) - (data.chain_stats?.spent_txo_sum ?? 0);
    const balance = (satoshis / 1e8).toFixed(8);
    return { chain, address, balance, raw: satoshis.toString(), funded: satoshis > 0 };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return { chain, address, balance: "0.0", raw: "0", funded: false };
  }
}

// ─── Public API ────────────────────────────────────────────────────────────

export function generateWallet(): {
  mnemonic: string;
  evmAddress: string;
  solAddress: string;
  btcAddress: string;
} {
  const mnemonic = bip39.generateMnemonic(128);
  return {
    mnemonic,
    evmAddress: deriveEvmAddress(mnemonic),
    solAddress: deriveSolanaAddress(mnemonic),
    btcAddress: deriveBtcAddress(mnemonic),
  };
}

export function walletFromMnemonic(mnemonic: string): {
  evmAddress: string;
  solAddress: string;
  btcAddress: string;
} | null {
  try {
    if (!bip39.validateMnemonic(mnemonic.trim())) return null;
    return {
      evmAddress: deriveEvmAddress(mnemonic.trim()),
      solAddress: deriveSolanaAddress(mnemonic.trim()),
      btcAddress: deriveBtcAddress(mnemonic.trim()),
    };
  } catch {
    return null;
  }
}

/** Check all chains, aborting immediately if signal fires */
export async function checkAddress(
  mnemonic: string,
  addresses: { evmAddress: string; solAddress: string; btcAddress: string },
  concurrency = 3,
  signal: AbortSignal = new AbortController().signal
): Promise<ScanResult | null> {
  const chains = [...CHAINS];
  const balances: ChainBalance[] = [];

  const tasks = chains.map((chain) => async (): Promise<ChainBalance> => {
    if (chain.type === "evm")     return checkEvmBalance(addresses.evmAddress, chain, signal);
    if (chain.type === "solana")  return checkSolanaBalance(addresses.solAddress, chain, signal);
    if (chain.type === "bitcoin") return checkBtcBalance(addresses.btcAddress, chain, signal);
    return { chain, address: "", balance: "0.0", raw: "0", funded: false };
  });

  for (let i = 0; i < tasks.length; i += concurrency) {
    if (signal.aborted) return null;
    const chunk = tasks.slice(i, i + concurrency);
    try {
      const results = await Promise.all(chunk.map((t) => t()));
      balances.push(...results);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return null;
      throw e;
    }
  }

  const funded = balances.some((b) => b.funded);
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mnemonic,
    address: addresses.evmAddress,
    timestamp: Date.now(),
    balances,
    funded,
  };
}
