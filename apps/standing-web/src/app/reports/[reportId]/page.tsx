import { getPaidReport, getReportPreview } from "@/lib/api";
import { ReportViewClient } from "@/components/ReportViewClient";

export const dynamic = "force-dynamic";

interface ReportPageProps {
  params: Promise<{ reportId: string }>;
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { reportId } = await params;
  const decodedId = decodeURIComponent(reportId);

  const [previewRes, paidProbe] = await Promise.all([
    getReportPreview(decodedId),
    getPaidReport(decodedId),
  ]);

  return (
    <ReportViewClient
      reportId={decodedId}
      preview={previewRes.ok ? previewRes.data : null}
      initialChallenge={paidProbe.challenge ?? previewRes.data?.challenge ?? null}
      demoMode={Boolean(previewRes.demoMode || paidProbe.demoMode)}
      offlineError={
        previewRes.ok ? null : (previewRes.error?.message ?? "Report preview unavailable.")
      }
    />
  );
}
