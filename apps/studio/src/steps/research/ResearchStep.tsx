/**
 * Step 1 — Research: what this ad is built from. Three live feeds (Pinterest, TikTok,
 * Instagram), the project Moodboard they save into, the UGC Formats library for ideas, and YouTube for videos to clip.
 */
import type { StepProps } from "../../app/studio.tsx";
import { PageHead } from "../../components/bits.tsx";
import { PLATFORM_ICON, STEP_ICON } from "../../components/glyphs.ts";
import { Icon, type IconName } from "../../components/Icon.tsx";
import { PLATFORMS, type Platform } from "../../lib/contract.ts";
import { PLATFORM_LABEL } from "../../lib/format.ts";
import { hrefFor, linkClick } from "../../lib/router.ts";
import "../../styles/steps/research.css";
import { FeedFrame } from "./FeedFrame.tsx";
import { FormatsView } from "./FormatsView.tsx";
import { MoodboardView } from "./MoodboardView.tsx";
import { YouTubeView } from "./YouTubeView.tsx";

export type ResearchTab = "moodboard" | "formats" | "youtube" | Platform;

/** The tab a path segment names; anything else is the Moodboard. */
export function researchTab(sub: string | null): ResearchTab {
  if (sub === "formats" || sub === "youtube") return sub;
  return PLATFORMS.find((p) => p === sub) ?? "moodboard";
}

export default function ResearchStep({ detail, sub }: StepProps) {
  const tab = researchTab(sub);
  const refs = detail.project.references;
  const pins = refs.filter((r) => r.kind === "image").length;
  const videos = refs.length - pins;
  const tabs: ReadonlyArray<{ id: ResearchTab; label: string; icon: IconName; count?: number }> = [
    { id: "moodboard", label: "Moodboard", icon: "bookmark", count: refs.length },
    ...PLATFORMS.map((p) => ({ id: p, label: PLATFORM_LABEL[p], icon: PLATFORM_ICON[p] })),
    { id: "formats", label: "UGC Formats", icon: "bulb" },
    { id: "youtube", label: "YouTube", icon: "film" },
  ];

  return (
    <>
      <PageHead icon={STEP_ICON.research} title="Research" lead={<>{refs.length === 0 ? "No references saved" : `${pins} ${pins === 1 ? "pin" : "pins"} · ${videos} ${videos === 1 ? "video" : "videos"} on the Moodboard`}</>} leadClass="num">
        <nav className="rtabs" aria-label="Research">
          {tabs.map(({ id, label, icon, count }) => {
            const href = hrefFor({ key: detail.summary.key, step: "research", sub: id });
            return (
              <a key={id} href={href} onClick={linkClick(href)} className="rtab" data-tab={id} aria-current={tab === id ? "page" : undefined}>
                <Icon name={icon} />
                {label}
                {count ? <span className="num">{count}</span> : null}
              </a>
            );
          })}
        </nav>
      </PageHead>
      {tab === "moodboard" ? <MoodboardView detail={detail} /> : tab === "formats" ? <FormatsView /> : tab === "youtube" ? <YouTubeView /> : <FeedFrame key={tab} detail={detail} platform={tab} />}
    </>
  );
}
