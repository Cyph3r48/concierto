/** Settings: the AI model Maestro's edit crew runs on, and the speech recognition it listens with. */
import { PageHead } from "../components/bits.tsx";
import { ModelSettings } from "./ModelSettings.tsx";
import { SpeechSettings } from "./SpeechSettings.tsx";
import "../styles/settings.css";

export default function SettingsPage() {
  return (
    <>
      <PageHead icon="gear" title="Settings" lead="Choose the AI that runs Maestro's edit crew. Your choices and keys stay on this computer." />
      <ModelSettings />
      <SpeechSettings />
    </>
  );
}
