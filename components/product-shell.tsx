import { AppNav } from "@/components/app-nav";

export function ProductShell({
  children,
  authenticated = false,
  current,
}: {
  children?: React.ReactNode;
  authenticated?: boolean;
  current?: string;
}) {
  return (
    <div className="app-shell" data-authenticated={String(authenticated)} data-current={current}>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <AppNav authenticated={authenticated} />
      <div className="app-shell-content" id="main-content" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}
