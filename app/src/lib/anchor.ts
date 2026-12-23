
import {
  AnchorProvider,
  Program,
  type Idl,
} from "@coral-xyz/anchor";
import { PublicKey, type Connection } from "@solana/web3.js";
import type { AnchorWallet } from "@solana/wallet-adapter-react";
import idl from "@/idl/solana_invoice_mvp.json";

type InvoiceIdl = Idl & {
  accounts: [{ name: "invoice"; discriminator: number[] }];
  types: [
    {
      name: "invoice";
      type: {
        kind: "struct";
        fields: [
          { name: "merchant"; type: "pubkey" },
          { name: "amount"; type: "u64" },
          { name: "orderId"; type: "string" },
          { name: "isPaid"; type: "bool" },
        ];
      };
    },
  ];
};

export const PROGRAM_ID = new PublicKey(idl.address);

export function getInvoiceProgram(
  connection: Connection,
  wallet: AnchorWallet
) {
  const provider = new AnchorProvider(connection, wallet, {
    commitment: "confirmed",
  });
  return new Program(idl as Idl, provider) as Program<InvoiceIdl>;
}
