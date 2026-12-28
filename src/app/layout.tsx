import type { Metadata, Viewport } from 'next';
import './globals.css';
import { PairAuthProvider } from '@/context/PairAuthContext';
import { Navbar } from '@/components/Navbar';

export const metadata: Metadata = {
  title: 'DUOSPACE · 双人极简互动空间',
  description: '专为双人打造的账号联机互动平台，支持跨设备账号密码登录与两分钟临时匹配码连接，包含 GuessWhat、你画我猜、动态空间、美食地图、海龟汤、默契同频与盲写折纸故事。',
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
      <body className="antialiased min-h-dvh w-full overflow-x-clip flex flex-col bg-[#EEF3FD] text-[#2C3345]">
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
