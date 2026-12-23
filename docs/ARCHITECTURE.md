# Архитектура Solana Invoice Payments

## Общий поток

Next.js-клиент подключается к Solana Devnet через Wallet Adapter. Продавец подписывает `create_invoice`, которая создаёт счёт в PDA. Покупатель загружает этот PDA, проверяет сохранённые данные и подписывает `pay_invoice`. Программа переводит SOL продавцу через CPI и отмечает аккаунт оплаченным.

## PDA инвойса

Адрес счёта вычисляется программой и приложением одинаково:

```text
seeds = [
  b"invoice",
  merchant_pubkey.as_ref(),
  order_id.as_bytes()
]
```

В TypeScript это соответствует `[Buffer.from("invoice"), merchantPubkey.toBuffer(), Buffer.from(orderId)]` и `PublicKey.findProgramAddressSync`. Order ID должен занимать от 1 до 32 байт UTF-8: контракт резервирует максимум 32 байта под строку. Один и тот же Order ID может использоваться разными продавцами, так как публичный ключ продавца входит в seed.

## Хранение аккаунта

`Invoice` сериализуется Anchor в следующем виде:

| Поле | Тип | Размер |
| --- | --- | ---: |
| Discriminator Anchor | `[u8; 8]` | 8 байт |
| `merchant` | `Pubkey` | 32 байта |
| `amount` | `u64` (lamports) | 8 байт |
| `order_id` | `String` (4 байта длины + до 32 байт UTF-8) | 36 байт |
| `is_paid` | `bool` | 1 байт |
| **Всего выделяется** |  | **85 байт** |

Расчёт `space = 8 + 32 + 8 + (4 + 32) + 1` включает восьмибайтовый Anchor discriminator и максимальную ёмкость строки. Сумма хранится в lamports; клиент преобразует SOL в целое значение lamports до создания инструкции.

## Инструкции

### `create_invoice(amount_lamports, order_id)`

- `merchant` — подписант и плательщик rent за создание PDA.
- `invoice` — новый аккаунт с seed `invoice`, ключом продавца и байтами Order ID.
- `system_program` — системная программа для инициализации аккаунта.
- Контракт отклоняет нулевую сумму и Order ID длиннее 32 байт UTF-8.
- Контракт сохраняет ключ продавца, сумму, Order ID и начальный статус `is_paid = false`.
- Повторное создание с тем же PDA невозможно: адрес уже занят.

### `pay_invoice()`

- `payer` — подписавший транзакцию покупатель.
- `invoice` — изменяемый PDA; его seeds проверяются по продавцу и сохранённому Order ID.
- `merchant` — получатель; Anchor `has_one = merchant` проверяет совпадение ключа с полем аккаунта.
- Контракт запрещает продавцу оплачивать собственный счёт и повторно оплачивать уже закрытый счёт.
- После успешной проверки программа переводит сохранённое количество lamports и устанавливает `is_paid = true`.
- Перевод выполняется CPI-вызовом `system_program::transfer` от `payer` к `merchant`.

Изменение статуса и CPI выполняются в одной Solana-транзакции: если перевод завершается ошибкой, транзакция откатывается и счёт не помечается оплаченным.

## Приложение

- `app/src/app/` — Next.js App Router, интерфейс продавца и покупателя.
- `app/src/components/WalletContextProvider.tsx` — Phantom/Solflare и фиксированный Devnet RPC.
- `app/src/idl/solana_invoice_mvp.json` — IDL для Anchor-клиента; копия исходного IDL из `program/idl.json`.
- `app/src/lib/anchor.ts` — создание Anchor provider и экземпляра программы.
- `programs/solana_invoice_mvp/` — Anchor crate, включающий исходник `program/lib.rs` в workspace.
