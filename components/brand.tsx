import Image from "next/image";
import Link from "next/link";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="brand" aria-label="oddsup home">
      <Image
        src={compact ? "/brand/oddsup-mark.svg" : "/brand/oddsup-lockup.svg"}
        alt=""
        width={compact ? 36 : 148}
        height={36}
      />
    </Link>
  );
}
