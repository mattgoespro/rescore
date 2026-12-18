import type { JSX } from "react";
import { formatVotes } from "../../../../shared/types";
import Stat from "./stat";

export default function Stats({
  voteAverage,
  predicted,
  interest,
  voteCount,
}: {
  voteAverage: number;
  /** The rating the user would give, and the chance they would pick it. */
  predicted: number | undefined;
  interest: number | undefined;
  voteCount: number;
}): JSX.Element {
  return (
    <div className="mb-3.5 flex flex-wrap gap-x-5 gap-y-3 border-b border-line pb-3.5">
      <Stat label="IMDb" value={voteAverage.toFixed(1)} />
      {predicted != null ? (
        <Stat label="Predicted" value={predicted.toFixed(1)} />
      ) : null}
      {interest != null ? (
        <Stat label="Interest" value={`${Math.round(interest)}%`} />
      ) : null}
      <Stat label="Votes" value={formatVotes(voteCount)} />
    </div>
  );
}
