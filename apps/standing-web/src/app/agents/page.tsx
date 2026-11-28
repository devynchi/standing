import { GRADES, type Grade } from "@standing/core/browser";
import { listAgents } from "@/lib/api";
import { AgentsDirectoryClient } from "@/components/AgentsDirectoryClient";

export const dynamic = "force-dynamic";

interface AgentsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function readParam(
  params: Record<string, string | string[] | undefined>,
  key: string
): string {
  const val = params[key];
  return typeof val === "string" ? val : Array.isArray(val) ? (val[0] ?? "") : "";
}

export default async function AgentsPage({ searchParams }: AgentsPageProps) {
  const sp = await searchParams;
  const q = readParam(sp, "q");
  const minScoreStr = readParam(sp, "minScore");
  const gradeRaw = readParam(sp, "grade");
  const minVolumeStr = readParam(sp, "minVolume");
  const minAgeStr = readParam(sp, "minAgeDays");

  const validGrade = (GRADES as readonly string[]).includes(gradeRaw)
    ? (gradeRaw as Grade)
    : "";

  const res = await listAgents({
    q: q || undefined,
    minScore: minScoreStr ? Number(minScoreStr) : undefined,
    grade: validGrade,
    minVolume: minVolumeStr ? Number(minVolumeStr) : undefined,
    minAgeDays: minAgeStr ? Number(minAgeStr) : undefined,
    limit: 100,
  });

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">AGENT DIRECTORY · BSC MAINNET</div>
        <h1 className="page-title">Rated Agents Directory</h1>
        <p className="page-subtitle">
          Filter Binance Agent ID-verified agents by credit score, grade band, x402 payment
          volume, and verified tenure.
        </p>
      </div>

      <AgentsDirectoryClient
        agents={res.ok && res.data ? res.data.agents : []}
        total={res.ok && res.data ? res.data.total : 0}
        demoMode={Boolean(res.demoMode)}
        offlineError={res.ok ? null : (res.error?.message ?? "Failed to load directory.")}
        initialFilters={{
          q,
          minScore: minScoreStr,
          grade: validGrade,
          minVolume: minVolumeStr,
          minAgeDays: minAgeStr,
        }}
      />
    </div>
  );
}
