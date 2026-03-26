import { StudioShell } from "@/components/studio-shell";
import { getWorkspace } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function Home() {
  const workspace = await getWorkspace();

  return <StudioShell initialWorkspace={workspace} />;
}
