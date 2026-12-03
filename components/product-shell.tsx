import { AppNav } from "@/components/app-nav";
import { MarketDataStatusProvider, type MarketDataStatus } from "@/components/market-data-status";

export function ProductShell({
  children,
  authenticated = false,
  current,
  marketDataStatus,
}: {
  children?: React.ReactNode;
  authenticated?: boolean;
  current?: string;
  marketDataStatus?: MarketDataStatus;
}) {
  return (
    <MarketDataStatusProvider initialStatus={marketDataStatus}>
      <div className="app-shell" data-authenticated={String(authenticated)} data-current={current}>
        <a href="#main-content" className="skip-link">Skip to content</a>
        <AppNav authenticated={authenticated} />
        <div className="app-shell-content" id="main-content" tabIndex={-1}>
          {children}
        </div>
      </div>
    </MarketDataStatusProvider>
  );
}
