/** Settings: the AI model Maestro's edit crew runs on, the keys the Studio steps use, and speech recognition. */
import { PageHead } from "../components/bits.tsx";
import { ModelSettings } from "./ModelSettings.tsx";
import { ProviderKeys } from "./ProviderKeys.tsx";
import { SpeechSettings } from "./SpeechSettings.tsx";
import "../styles/settings.css";

export default function SettingsPage() {
  return (
    <>
      <PageHead icon="gear" title="Settings" lead="Choose the AI that runs Maestro's edit crew, and connect the services the Studio steps use. Your choices and keys stay on this computer." />
      <ModelSettings />
      <ProviderKeys />
      <SpeechSettings />
    </>
  );
}
