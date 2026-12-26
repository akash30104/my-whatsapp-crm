import Image from "next/image";

import { cn } from "@/lib/utils";
import logo from "../../../public/logo.png";

/** Company logo. Its letters are black, so it always sits on white. */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex w-fit shrink-0 rounded-md bg-white p-1", className)}>
      <Image src={logo} alt="Plant Green Inertia" className="h-full w-auto" priority unoptimized />
    </span>
  );
}
