import { useEffect, useState, type JSX } from "react";
import type { TitleReview, TitleReviews } from "@rescore/core/wire";
import { formatVotes } from "../../../../shared/types";
import { btn, iconBtn } from "../../lib/ui";
import { cn } from "../../lib/cn";
import { errorMessage } from "../../lib/error-message";
import { IconExternal } from "../icons";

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
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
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
  const meta = [
    review.rating != null ? `${review.rating}/10` : "No score",
    date,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex flex-col gap-1 rounded-control bg-wash-6 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-semibold text-ink">
          {review.author}
        </span>
        <span className="shrink-0 text-muted tabular">{meta}</span>
      </div>
      <p
        className={cn(
          "m-0 text-xs leading-copy whitespace-pre-line text-muted",
          !open && "line-clamp-5",
        )}
      >
        {review.content}
      </p>
      <div className="flex items-center gap-3 text-xs">
        {long ? (
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 font-semibold text-muted hover:text-ink"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "Show less" : "Read all"}
          </button>
        ) : null}
        {review.url.startsWith("https://") ? (
          <a
            className="font-semibold text-muted no-underline hover:text-ink"
            href={review.url}
            target="_blank"
            rel="noreferrer"
          >
            On TMDb
          </a>
        ) : null}
      </div>
    </li>
  );
}
