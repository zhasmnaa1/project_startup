import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import WalletContextProvider from "@/components/WalletContextProvider";
import "@solana/wallet-adapter-react-ui/styles.css";

export const metadata: Metadata = {
  title: "Solana Invoice Payments",
  description: "Создавайте и оплачивайте инвойсы прямо в Solana Devnet.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ru" className="h-full antialiased">
      <body className="min-h-full">
        <WalletContextProvider>{children}</WalletContextProvider>
      </body>
    </html>
  );
}
