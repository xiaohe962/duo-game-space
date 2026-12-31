// Shared brand logo mark for the sign-in screen and the room.
export function PairCats({ className }: { className?: string }) {
  return (
    <img
      src="/logo.png"
      alt="喵喵空间 Logo"
      width={256}
      height={256}
      decoding="async"
      className={`rounded-3xl object-cover shadow-xs ring-1 ring-black/5 ${className || ''}`}
    />
  );
}
