import type { Grade } from "@standing/core/browser";
import { gradeTier } from "@/lib/format";

interface GradeBadgeProps {
  grade: Grade | string;
  size?: "sm" | "md" | "lg";
}

export function GradeBadge({ grade, size = "md" }: GradeBadgeProps) {
  const tier = gradeTier(grade);
  return (
    <span
      className={`grade-badge grade-${size} grade-${tier}`}
      aria-label={`Credit grade ${grade}`}
    >
      {grade}
    </span>
  );
}
