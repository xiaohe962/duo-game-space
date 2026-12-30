import type { Metadata, Viewport } from 'next';
import './globals.css';
import { PairAuthProvider } from '@/context/PairAuthContext';
import { Navbar } from '@/components/Navbar';

export const metadata: Metadata = {
  title: 'DuoSpace · 两个人的小空间',
  description: '一起猜词、画画、写故事，记下喜欢的店和两个人的日常。',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const supabaseOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const rawProxyPath = process.env.NEXT_PUBLIC_SUPABASE_PROXY_PATH?.trim();
  const isProxyEnabled = Boolean(
    rawProxyPath && rawProxyPath !== 'false' && rawProxyPath !== 'direct'
  );
  const isWsDirect = process.env.NEXT_PUBLIC_SUPABASE_WS_DIRECT?.trim() === 'true';

  const hasValidSupabaseOrigin = Boolean(
    supabaseOrigin && supabaseOrigin.startsWith('http') && !supabaseOrigin.includes('your-project')
  );
  // 仅在未启用代理或开启了 WebSocket 直连时预热海外源站，避免代理模式下产生闲置握手
  const shouldPreconnectSupabase = hasValidSupabaseOrigin && (!isProxyEnabled || isWsDirect);

  return (
    <html lang="zh-CN">
      <head>
        {shouldPreconnectSupabase && (
          <>
            <link rel="preconnect" href={supabaseOrigin} crossOrigin="anonymous" />
            <link rel="dns-prefetch" href={supabaseOrigin} />
          </>
        )}
      </head>
      <body className="antialiased min-h-dvh w-full overflow-x-clip flex flex-col bg-[#f8f8f4] text-[#273933]">
        <PairAuthProvider>
          <Navbar />
          <main className="flex-1 min-h-0 w-full flex flex-col">
            {children}
          </main>
        </PairAuthProvider>
      </body>
    </html>
  );
}
