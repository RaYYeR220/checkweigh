import type { Metadata, Viewport } from 'next';
import { Funnel_Display, Funnel_Sans, Geist_Mono } from 'next/font/google';
import './globals.css';

const display = Funnel_Display({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-display' });
const sans = Funnel_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-sans' });
const mono = Geist_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono' });

export const metadata: Metadata = {
  title: 'Checkweigh: pay for what arrived',
  description:
    'An AI purchasing agent for a café pays suppliers through holds on QDay Aevum. The owner’s AP2 mandate is enforced on-chain and the supplier is paid only for what the café counts in.',
};

export const viewport: Viewport = { themeColor: '#f7f5f0' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
