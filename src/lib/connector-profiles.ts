import { promises as fs } from "node:fs";
import path from "node:path";

export interface ConnectorCredentialProfile {
  alias: string;
  platform: string;
  username: string;
  password?: string;
  passwordEnv?: string;
  loginMode: "cookie-reuse" | "password-fill" | "manual-assist";
  allowCookieReuse: boolean;
  requires2FA: boolean;
  loginUrl?: string;
  notes?: string;
}

interface ConnectorProfilesFile {
  profiles: ConnectorCredentialProfile[];
}

function localProfilePath() {
  return path.join(process.cwd(), "config", "connector-profiles.local.json");
}

function localExamplePath() {
  return path.join(process.cwd(), "config", "connector-profiles.local.example.json");
}

function repoExamplePath() {
  return path.join(process.cwd(), "config", "connector-profiles.example.json");
}

async function exists(filePath: string) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function getConnectorProfilesFilePath() {
  if (process.env.CONNECTOR_PROFILE_PATH) {
    return path.resolve(
      /* turbopackIgnore: true */ process.cwd(),
      process.env.CONNECTOR_PROFILE_PATH,
    );
  }

  const candidatePaths = [localProfilePath(), localExamplePath(), repoExamplePath()];

  for (const candidate of candidatePaths) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return localExamplePath();
}

export async function readConnectorProfiles() {
  const filePath = await getConnectorProfilesFilePath();
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw) as ConnectorProfilesFile;
}

export async function readConnectorProfile(alias: string) {
  const file = await readConnectorProfiles();
  return file.profiles.find((profile) => profile.alias === alias) ?? null;
}

export function resolveConnectorPassword(profile: ConnectorCredentialProfile) {
  if (profile.password) {
    return profile.password;
  }

  if (profile.passwordEnv) {
    return process.env[profile.passwordEnv] ?? "";
  }

  return "";
}
