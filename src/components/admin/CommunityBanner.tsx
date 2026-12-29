interface Props {
  name: string | null;
  logoUrl: string | null;
  tagline: string | null;
}

export default function CommunityBanner({ name, logoUrl, tagline }: Props) {
  const displayName = name ?? 'Community';

  return (
    <div className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-zinc-200 bg-white pl-16 pr-16 md:h-24 md:gap-3 md:px-6 dark:border-zinc-800 dark:bg-zinc-950">
      {logoUrl ? (
        <img
          src={logoUrl}
          alt={`${displayName} logo`}
          className="h-10 w-10 flex-shrink-0 rounded-md object-cover md:h-20 md:w-20"
        />
      ) : (
        <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md bg-zinc-100 md:h-20 md:w-20 dark:bg-zinc-800">
          <span className="text-lg font-semibold md:text-3xl text-zinc-400 dark:text-zinc-500">
            {displayName.charAt(0).toUpperCase()}
          </span>
        </div>
      )}
      <div className="min-w-0">
        <p className="truncate text-base font-semibold md:text-[21px] text-zinc-900 dark:text-zinc-50">{displayName}</p>
        {tagline && (
          <p className="truncate text-xs text-zinc-500 md:text-lg dark:text-zinc-400">{tagline}</p>
        )}
      </div>
    </div>
  );
}
