"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { BN } from "@coral-xyz/anchor";
import { Buffer } from "buffer";
import { useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { ArrowDownLeft, ArrowUpRight, Check, Copy, ExternalLink, FileText, LoaderCircle, ShieldCheck, Wallet } from "lucide-react";
import { getInvoiceProgram, PROGRAM_ID } from "@/lib/anchor";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((module) => module.WalletMultiButton),
  { ssr: false }
);

type InvoiceOnChain = {
  merchant: PublicKey;
  amount: BN;
  orderId: string;
  isPaid: boolean;
};

type InvoiceView = {
  address: string;
  merchant: string;
  orderId: string;
  amountSol: string;
  isPaid: boolean;
};

function toLamports(input: string): BN {
  const normalized = input.trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,9})?$/.test(normalized)) {
    throw new Error("Введите сумму SOL с точностью не более 9 знаков после запятой.");
  }
  const [whole, fraction = ""] = normalized.split(".");
  const amount = new BN(whole)
    .mul(new BN(LAMPORTS_PER_SOL))
    .add(new BN(fraction.padEnd(9, "0") || "0"));
  if (amount.isZero() || amount.bitLength() > 64) {
    throw new Error("Сумма должна быть больше нуля и помещаться в u64.");
  }
  return amount;
}

function fromLamports(value: BN): string {
  const whole = value.div(new BN(LAMPORTS_PER_SOL)).toString();
  const decimals = value
    .mod(new BN(LAMPORTS_PER_SOL))
    .toString()
    .padStart(9, "0")
    .replace(/0+$/, "");
  return decimals ? `${whole}.${decimals}` : whole;
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/already in use|account already exists/i.test(message)) {
    return "Счёт с таким Order ID уже существует для этого продавца.";
  }
  if (/InvalidOrderId|0x1771|6001/i.test(message)) {
    return "Order ID должен содержать от 1 до 32 байт UTF-8.";
  }
  if (/InvalidAmount|0x1772|6002/i.test(message)) {
    return "Сумма счёта должна быть больше нуля.";
  }
  if (/MerchantCannotPay|0x1773|6003/i.test(message)) {
    return "Продавец не может оплатить собственный счёт.";
  }
  if (/AlreadyPaid|already paid|0x1770|6000/i.test(message)) {
    return "Этот счёт уже оплачен.";
  }
  if (/insufficient funds|attempt to debit|insufficient lamports/i.test(message)) {
    return "Недостаточно SOL для оплаты суммы и комиссии транзакции.";
  }
  if (/walletnotconnected|wallet.*not connected/i.test(message)) {
    return "Сначала подключите кошелёк Phantom или Solflare.";
  }
  return message;
}

export default function Home() {
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const { publicKey } = useWallet();
  const [orderId, setOrderId] = useState("INV-101");
  const [amountSol, setAmountSol] = useState("0.05");
  const [invoiceAddress, setInvoiceAddress] = useState("");
  const [invoice, setInvoice] = useState<InvoiceView | null>(null);
  const [status, setStatus] = useState("Подключите кошелёк, чтобы создать или оплатить счёт.");
  const [transaction, setTransaction] = useState("");
  const [balance, setBalance] = useState<{ owner: string; sol: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!publicKey) return;
    let active = true;
    connection.getBalance(publicKey, "confirmed").then(
      (lamports) => {
        if (active) {
          setBalance({
            owner: publicKey.toBase58(),
            sol: lamports / LAMPORTS_PER_SOL,
          });
        }
      },
      (error: unknown) => {
        if (active) setStatus(`Не удалось загрузить баланс: ${describeError(error)}`);
      }
    );
    return () => {
      active = false;
    };
  }, [connection, publicKey, transaction]);

  async function fetchInvoice(address: string): Promise<InvoiceView> {
    if (!wallet) throw new Error("Сначала подключите кошелёк Phantom или Solflare.");
    const pda = new PublicKey(address.trim());
    const info = await connection.getAccountInfo(pda, "confirmed");
    if (!info) throw new Error("Счёт не найден в Solana Devnet. Проверьте адрес PDA.");
    if (!info.owner.equals(PROGRAM_ID)) {
      throw new Error("Этот адрес не принадлежит программе Solana Invoice Payments.");
    }

    const program = getInvoiceProgram(connection, wallet);
    const data = (await program.account.invoice.fetch(pda)) as InvoiceOnChain;
    return {
      address: pda.toBase58(),
      merchant: data.merchant.toBase58(),
      orderId: data.orderId,
      amountSol: fromLamports(data.amount),
      isPaid: data.isPaid,
    };
  }

  async function createInvoice() {
    if (!wallet || !publicKey) {
      setStatus("Сначала подключите кошелёк продавца.");
      return;
    }

    setBusy(true);
    setTransaction("");
    try {
      const cleanOrderId = orderId.trim();
      const orderBytes = Buffer.from(cleanOrderId, "utf8");
      if (orderBytes.length === 0 || orderBytes.length > 32) {
        throw new Error("Order ID должен содержать от 1 до 32 байт UTF-8.");
      }
      const lamports = toLamports(amountSol);
      const programInfo = await connection.getAccountInfo(PROGRAM_ID, "confirmed");
      if (!programInfo?.executable) {
        throw new Error("Программа не найдена в Devnet. Проверьте деплой и Program ID.");
      }

      const [pda] = PublicKey.findProgramAddressSync(
        [Buffer.from("invoice"), publicKey.toBuffer(), Buffer.from(cleanOrderId, "utf8")],
        PROGRAM_ID
      );
      setStatus("Подтвердите создание счёта в кошельке…");
      const program = getInvoiceProgram(connection, wallet);
      const signature = await program.methods
        .createInvoice(lamports, cleanOrderId)
        .accounts({
          invoice: pda,
          merchant: publicKey,
          systemProgram: SystemProgram.programId,
        })
        .rpc();

      setTransaction(signature);
      setInvoiceAddress(pda.toBase58());
      setInvoice({
        address: pda.toBase58(),
        merchant: publicKey.toBase58(),
        orderId: cleanOrderId,
        amountSol: fromLamports(lamports),
        isPaid: false,
      });
      setStatus("Счёт создан в Devnet и ожидает оплаты.");
    } catch (error) {
      setStatus(`Не удалось создать счёт: ${describeError(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function loadInvoice() {
    setBusy(true);
    setTransaction("");
    try {
      const loaded = await fetchInvoice(invoiceAddress);
      setInvoice(loaded);
      setStatus(loaded.isPaid ? "Этот счёт уже оплачен." : "Счёт найден в Devnet и ожидает оплаты.");
    } catch (error) {
      setInvoice(null);
      setStatus(`Не удалось загрузить счёт: ${describeError(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function payInvoice() {
    if (!wallet || !publicKey || !invoice) {
      setStatus("Подключите кошелёк и загрузите счёт для оплаты.");
      return;
    }

    setBusy(true);
    setTransaction("");
    try {
      const current = await fetchInvoice(invoice.address);
      setInvoice(current);
      if (current.isPaid) throw new Error("AlreadyPaid");
      if (publicKey.toBase58() === current.merchant) {
        throw new Error("Для оплаты подключите кошелёк покупателя, отличный от кошелька продавца.");
      }

      setStatus(`Подтвердите оплату ${current.amountSol} SOL в кошельке…`);
      const program = getInvoiceProgram(connection, wallet);
      const signature = await program.methods
        .payInvoice()
        .accounts({
          invoice: new PublicKey(current.address),
          payer: publicKey,
          merchant: new PublicKey(current.merchant),
          systemProgram: SystemProgram.programId,
        })
        .rpc();

      setTransaction(signature);
      setStatus("Транзакция отправлена и подтверждена. Счёт оплачен.");
      try {
        const refreshed = await fetchInvoice(current.address);
        setInvoice(refreshed);
        setStatus(refreshed.isPaid ? "Оплачено! Статус подтверждён данными блокчейна." : "Транзакция подтверждена; обновите счёт для проверки статуса.");
      } catch {
        setStatus("Транзакция подтверждена. Проверьте её в Explorer и обновите счёт.");
      }
    } catch (error) {
      setStatus(`Ошибка оплаты: ${describeError(error)}`);
    } finally {
      setBusy(false);
    }
  }

  async function copyAddress() {
    if (!invoice) return;
    try {
      await navigator.clipboard.writeText(invoice.address);
      setStatus("Адрес PDA скопирован.");
    } catch (error) {
      setStatus(`Не удалось скопировать PDA: ${describeError(error)}`);
    }
  }

  const formattedBalance =
    publicKey && balance?.owner === publicKey.toBase58()
      ? `${balance.sol.toFixed(4)} SOL`
      : "— SOL";

  return (
    <main className="min-h-screen px-4 py-6 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl">
        <header className="flex flex-wrap items-center justify-between gap-5 border-b border-slate-800 pb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-violet-500">
              <FileText size={22} />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight sm:text-xl">Solana Invoice Payments</h1>
              <p className="text-xs text-slate-400">Ончейн-инвойсы на Solana</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300">
              <span className="mr-2 inline-block h-2 w-2 rounded-full bg-emerald-400" />
              Devnet Live
            </span>
            <span className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-2 text-sm text-slate-300">
              <Wallet size={16} className="text-violet-300" />
              {formattedBalance}
            </span>
            <WalletMultiButton />
          </div>
        </header>

        <section className="py-12 sm:py-16">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-violet-500/20 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-300">
            <ShieldCheck size={14} /> SOLANA DEVNET · SECURE ON-CHAIN PAYMENTS
          </div>
          <h2 className="max-w-3xl text-4xl font-bold tracking-tight sm:text-5xl">
            Счёт на блокчейне.
            <span className="block bg-gradient-to-r from-violet-300 to-emerald-300 bg-clip-text text-transparent">
              Оплата без посредников.
            </span>
          </h2>
          <p className="mt-4 max-w-2xl text-sm leading-6 text-slate-400 sm:text-base">
            Создавайте платёжные запросы и принимайте SOL напрямую на кошелёк продавца. Каждая операция проверяется в Solana Devnet.
          </p>
        </section>

        <section className="grid gap-5 lg:grid-cols-2">
          <article className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-2xl shadow-violet-950/10 sm:p-7">
            <div className="mb-7 flex items-start justify-between gap-4">
              <div>
                <span className="text-xs font-semibold tracking-widest text-violet-300">ПАНЕЛЬ ПРОДАВЦА</span>
                <h3 className="mt-2 text-2xl font-semibold">Создать счёт</h3>
                <p className="mt-2 text-sm text-slate-400">Счёт будет сохранён в блокчейне Solana.</p>
              </div>
              <span className="rounded-xl bg-violet-500/10 p-3 text-violet-300"><ArrowUpRight size={20} /></span>
            </div>
            <div className="space-y-5">
              <div>
                <label htmlFor="orderId" className="mb-2 block text-sm font-medium text-slate-300">Order ID</label>
                <input id="orderId" value={orderId} maxLength={32} onChange={(event) => setOrderId(event.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 outline-none transition focus:border-violet-400" placeholder="INV-101" />
                <p className="mt-1.5 text-xs text-slate-500">Уникальный идентификатор заказа (до 32 байт UTF-8).</p>
              </div>
              <div>
                <label htmlFor="amount" className="mb-2 block text-sm font-medium text-slate-300">Сумма в SOL</label>
                <div className="relative">
                  <input id="amount" type="text" inputMode="decimal" value={amountSol} onChange={(event) => setAmountSol(event.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 pr-16 outline-none transition focus:border-violet-400" placeholder="0.05" />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm text-slate-500">SOL</span>
                </div>
              </div>
              <button type="button" onClick={createInvoice} disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 py-3.5 font-semibold transition hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? <><LoaderCircle size={18} className="animate-spin" /> Pending...</> : <><FileText size={18} /> Создать инвойс</>}
              </button>
            </div>
          </article>

          <article className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-2xl shadow-emerald-950/10 sm:p-7">
            <div className="mb-7 flex items-start justify-between gap-4">
              <div>
                <span className="text-xs font-semibold tracking-widest text-emerald-300">ПАНЕЛЬ ПОКУПАТЕЛЯ</span>
                <h3 className="mt-2 text-2xl font-semibold">Оплатить счёт</h3>
                <p className="mt-2 text-sm text-slate-400">Загрузите счёт и оплатите его с другого кошелька.</p>
              </div>
              <span className="rounded-xl bg-emerald-500/10 p-3 text-emerald-300"><ArrowDownLeft size={20} /></span>
            </div>
            <label htmlFor="invoicePda" className="mb-2 block text-sm font-medium text-slate-300">Адрес инвойса (PDA)</label>
            <div className="mb-5 flex flex-col gap-3 sm:flex-row">
              <input id="invoicePda" value={invoiceAddress} onChange={(event) => { setInvoiceAddress(event.target.value); setInvoice(null); }} className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm outline-none transition focus:border-emerald-400" placeholder="Вставьте адрес PDA" />
              <button type="button" onClick={loadInvoice} disabled={busy || !invoiceAddress.trim()} className="rounded-xl border border-emerald-500/40 px-5 py-3 text-sm font-semibold text-emerald-300 transition hover:bg-emerald-500/10 disabled:cursor-not-allowed disabled:opacity-50">
                Загрузить
              </button>
            </div>
            <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/80 p-5">
              <div className="flex items-center justify-between gap-4 text-sm">
                <span className="text-slate-400">Заказ</span><span className="font-medium">{invoice?.orderId ?? "—"}</span>
              </div>
              <div className="flex items-center justify-between gap-4 text-sm">
                <span className="text-slate-400">Статус</span>
                <span className={`inline-flex items-center gap-1.5 font-medium ${invoice?.isPaid ? "text-emerald-300" : "text-amber-300"}`}>
                  {invoice?.isPaid ? <><Check size={15} /> ✅ Оплачено</> : "⏳ Ожидает оплаты"}
                </span>
              </div>
              {invoice && (
                <div className="flex items-center justify-between gap-3 border-t border-slate-800 pt-3">
                  <span className="shrink-0 text-xs text-slate-500">PDA</span>
                  <span className="min-w-0 truncate font-mono text-xs text-slate-400">{invoice.address}</span>
                  <button type="button" onClick={copyAddress} aria-label="Скопировать адрес PDA" className="shrink-0 rounded-lg p-2 text-slate-400 transition hover:bg-slate-800 hover:text-white"><Copy size={15} /></button>
                </div>
              )}
              {invoice && <p className="break-all text-xs text-slate-500">Продавец: {invoice.merchant}</p>}
              <div className="border-t border-slate-800 pt-4">
                <p className="text-sm text-slate-400">Сумма к оплате</p>
                <p className="mt-1 text-3xl font-bold tracking-tight">{invoice?.amountSol ?? "—"} <span className="text-lg font-medium text-slate-400">SOL</span></p>
              </div>
            </div>
            <button type="button" onClick={payInvoice} disabled={busy || !invoice || invoice.isPaid} className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 font-semibold transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50">
              {busy ? <><LoaderCircle size={18} className="animate-spin" /> Pending...</> : invoice?.isPaid ? "Счёт уже оплачен" : "Оплатить счёт"}
            </button>
          </article>
        </section>

        <section className="mt-5 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
          <div className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck size={17} className="text-emerald-300" /> Ончейн-аудит</div>
          <p role="status" aria-live="polite" className="mt-3 break-words text-sm leading-6 text-slate-300">{status}</p>
          {transaction && (
            <a className="mt-3 inline-flex items-center gap-2 break-all text-sm text-emerald-300 underline underline-offset-4" href={`https://explorer.solana.com/tx/${transaction}?cluster=devnet`} target="_blank" rel="noreferrer">
              Смотреть транзакцию в Solana Explorer <ExternalLink size={14} className="shrink-0" />
            </a>
          )}
        </section>
        <footer className="mt-8 border-t border-slate-800 py-5 text-center text-xs text-slate-500">
          Solana Invoice Payments <span className="mx-2">·</span> Program{" "}
          <a className="text-slate-400 underline underline-offset-2" href={`https://explorer.solana.com/address/${PROGRAM_ID.toBase58()}?cluster=devnet`} target="_blank" rel="noreferrer">Devnet Explorer</a>
        </footer>
      </div>
    </main>
  );
}
