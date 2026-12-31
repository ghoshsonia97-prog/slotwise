import type { Metadata } from "next";
import { ToastProvider } from "@/components/ui/toast";
import { getPublicEnv } from "@/schemas/env";
import "./globals.css";

const appUrl = getPublicEnv().NEXT_PUBLIC_APP_URL;

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: {
    default: "Slotwise — Every appointment, beautifully organized",
    template: "%s | Slotwise",
  },
  description:
    "Discover verified local businesses, book conflict-free appointments, and manage schedules effortlessly with Slotwise.",
  openGraph: {
    type: "website",
    siteName: "Slotwise",
    title: "Slotwise — Every appointment, beautifully organized",
    description:
      "Discover verified local businesses, book conflict-free appointments, and manage schedules effortlessly with Slotwise.",
    url: "/",
  },
  twitter: {
    card: "summary",
    title: "Slotwise — Every appointment, beautifully organized",
    description:
      "Discover verified local businesses, book conflict-free appointments, and manage schedules effortlessly with Slotwise.",
  },
};

const THEME_INIT_SCRIPT = `
(function(){
  try {
    var saved = localStorage.getItem("slotwise-theme");
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    if (saved === "dark" || (!saved && prefersDark)) {
      document.documentElement.classList.add("dark");
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground font-sans">
        <ToastProvider>{children}</ToastProvider>
      </body>
    </html>
  );
}
