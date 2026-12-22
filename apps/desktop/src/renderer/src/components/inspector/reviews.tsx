import { useEffect, useState, type JSX } from "react";
import type { TitleReview, TitleReviews } from "@rescore/core/wire";
import { formatVotes } from "../../../../shared/types";
import { btn, iconBtn } from "../../lib/ui";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../lib/error-message";
import { IconExternal, IconStar } from "../icons";

/** Reviews shown before "Show more". */
const FIRST_REVIEWS = 5;

type Load =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | { state: "ready"; data: TitleReviews };

/**
 * What TMDb users say about the title, beside the IMDb score. The catalogue
 * fetches them when a title is first opened, so they load after the panel.
 */
export default function Reviews({ imdbId }: { imdbId: string }): JSX.Element {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [showAll, setShowAll] = useState(false);

  // The panel remounts this per title, so the first state is always "loading".
  useEffect(() => {
    let cancelled = false;
    window.api.reviews(imdbId).then(
      (data) => {
        if (!cancelled) setLoad({ state: "ready", data });
      },
      (error: unknown) => {
        if (!cancelled)
          setLoad({
            state: "failed",
            message: errorMessage(error, "TMDb reviews could not be loaded."),
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [imdbId]);

  if (load.state !== "ready")
    return (
      <section className="mb-3 flex flex-col gap-1.5">
        <h3 className="kicker">Reviews</h3>
        <p className="m-0 text-xs leading-copy text-muted">
          {load.state === "loading" ? "Loading TMDb reviews…" : load.message}
        </p>
      </section>
    );

  const { data } = load;
  const shown = showAll ? data.reviews : data.reviews.slice(0, FIRST_REVIEWS);
  const hidden = data.reviews.length - shown.length;
  const summary = [
    data.tmdbRating != null
      ? `TMDb ${data.tmdbRating.toFixed(1)} from ${formatVotes(data.tmdbVotes ?? 0)} ${data.tmdbVotes === 1 ? "vote" : "votes"}`
      : null,
    data.totalReviews === 1 ? "1 review" : `${data.totalReviews} reviews`,
    data.totalReviews > data.reviews.length
      ? `${data.reviews.length} shown`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="mb-3 flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="kicker">Reviews</h3>
          <span className="text-xs leading-copy text-muted tabular">
            {data.tmdbUrl ? summary : "TMDb has no record of this title."}
          </span>
        </div>
        {data.tmdbUrl ? (
          <a
            className={`${iconBtn("bare")} size-7`}
            href={data.tmdbUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open reviews on TMDb"
            title="Open reviews on TMDb"
          >
            <IconExternal className="size-4" />
          </a>
        ) : null}
      </div>
      {shown.length ? (
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {shown.map((review) => (
            <ReviewItem key={review.url || review.createdAt} review={review} />
          ))}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <button
          type="button"
          className={cn(btn("compact"), "self-start")}
          onClick={() => setShowAll(true)}
        >
          Show {hidden} more
        </button>
      ) : null}
    </section>
  );
}

function ReviewItem({ review }: { review: TitleReview }): JSX.Element {
  const [open, setOpen] = useState(false);
  const long = review.content.length > 420 || review.content.includes("\n");
  const date = review.createdAt
    ? new Date(review.createdAt).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null;
  const cut = long && !open;
  return (
    <li className="flex flex-col gap-2.5">
      {/* The review, with a tail pointing down at its author, as IMDb lays it out. */}
      <div className="relative rounded-control border border-line bg-raised px-3 pt-2.5 pb-2 after:absolute after:-bottom-1.25 after:left-3.5 after:size-2.5 after:rotate-45 after:border-r after:border-b after:border-line after:bg-raised">
        <div
          className={cn(
            "mb-1.5 flex items-center gap-1 text-xs tabular",
            review.rating != null ? "text-warn" : "text-muted",
          )}
        >
          <IconStar className="size-3.5" />
          {review.rating != null ? `${review.rating}/10` : "No score"}
        </div>
        <p
          className={cn(
            "m-0 text-xs leading-copy whitespace-pre-line text-ink",
            cut &&
              "line-clamp-6 mask-[linear-gradient(to_bottom,black_65%,transparent)]",
          )}
        >
          {review.content}
        </p>
        {long ? (
          <button
            type="button"
            className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-xs font-semibold text-muted hover:text-ink"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Show less" : "Read all"}
          </button>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 pl-1 text-xs text-muted">
        <span
          className="grid size-5 shrink-0 place-items-center rounded-full bg-selected text-[11px] font-semibold text-accent-text"
          aria-hidden="true"
        >
          {review.author.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 truncate font-semibold text-accent-text">
          {review.author}
        </span>
        {date ? <span className="shrink-0">· {date}</span> : null}
        {review.url.startsWith("https://") ? (
          <>
            <span aria-hidden="true">·</span>
            <a
              className="shrink-0 text-accent-text no-underline hover:underline"
              href={review.url}
              target="_blank"
              rel="noreferrer"
            >
              On TMDb
            </a>
          </>
        ) : null}
      </div>
    </li>
  );
}
