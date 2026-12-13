import { BRAND_NAME } from "@ai4s/shared";
import lightLogo from "@/assets/logo.svg";
import darkLogo from "@/assets/logo-dark.svg";
import { cn } from "@/lib/cn";

export function BrandLogo({ className }: { className?: string }) {
  return <span className={cn("brand-logo block", className)}>
    <img src={lightLogo} alt={BRAND_NAME} className="brand-logo-light h-full w-full object-contain" />
    <img src={darkLogo} alt={BRAND_NAME} className="brand-logo-dark h-full w-full object-contain" />
  </span>;
}
