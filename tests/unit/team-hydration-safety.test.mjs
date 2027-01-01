import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = process.cwd();
const BOUNDARY_EXPIRES_AT = "2027-01-01T22:08:25.751Z";

function readWorkspaceFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function renderTeamManagerInTimezone(timeZoneEnv, props) {
  const script = `
    import fs from "node:fs";
    import path from "node:path";
    import { createRequire } from "node:module";
    import ts from "typescript";
    import React from "react";
    import { renderToString } from "react-dom/server";

    const nodeRequire = createRequire(import.meta.url);
    const ROOT = process.cwd();
    const cache = new Map();
    const passthrough = (tag) => ({ children, ...p }) => React.createElement(tag || "div", p, children);

    function loadTs(rel) {
      const full = path.join(ROOT, rel);
      if (cache.has(full)) return cache.get(full).exports;
      const src = fs.readFileSync(full, "utf8");
      const out = ts.transpileModule(src, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText;
      const mod = { exports: {} };
      cache.set(full, mod);
      const req = (id) => {
        if (id === "next/navigation") {
          return {
            useRouter: () => ({ refresh() {}, push() {} }),
            usePathname: () => "/dashboard/test/team",
          };
        }
        if (id === "lucide-react") {
          return new Proxy({}, {
            get: (_, k) => () => React.createElement("svg", { "data-icon": String(k) }),
          });
        }
        if (id === "@/components/ui/toast") {
          return { useToast: () => ({ toast() {} }) };
        }
        if (id === "@/components/ui/dialog") {
          return {
            Dialog: ({ open, children }) => (open ? React.createElement("div", null, children) : null),
            DialogContent: passthrough("div"),
            DialogDescription: passthrough("p"),
            DialogFooter: passthrough("div"),
            DialogHeader: passthrough("div"),
            DialogTitle: passthrough("h2"),
          };
        }
        if (id.startsWith("@/")) {
          const target = id.slice(2);
          for (const candidate of [
            path.join(ROOT, "src", target + ".ts"),
            path.join(ROOT, "src", target + ".tsx"),
          ]) {
            if (fs.existsSync(candidate)) {
              return loadTs(path.relative(ROOT, candidate));
            }
          }
        }
        return nodeRequire(id);
      };
      new Function("require", "module", "exports", out)(req, mod, mod.exports);
      return mod.exports;
    }

    const { TeamManager } = loadTs("src/components/dashboard/team-manager.tsx");
    const props = JSON.parse(process.argv[1]);
    process.stdout.write(renderToString(React.createElement(TeamManager, props)));
  `;

  return execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script, JSON.stringify(props)],
    {
      cwd: ROOT,
      env: { ...process.env, TZ: timeZoneEnv },
      encoding: "utf8",
    },
  );
}

test("Team page and TeamManager use deterministic timezone-pinned invite formatting", () => {
  const pageSrc = readWorkspaceFile("src/app/dashboard/[businessId]/team/page.tsx");
  const managerSrc = readWorkspaceFile("src/components/dashboard/team-manager.tsx");

  assert.match(pageSrc, /businessTimezone=\{ctx\.business\.timezone\}/);
  assert.doesNotMatch(managerSrc, /\.toLocaleDateString\(\s*\)/);
  assert.doesNotMatch(managerSrc, /\.toLocaleString\(\s*\)/);
  assert.match(managerSrc, /formatSubscriptionDate\(\s*inv\.expires_at,\s*businessTimezone,?\s*\)/);
  assert.match(managerSrc, /const \[nowMs, setNowMs\] = useState\(0\)/);
});

test("TeamManager SSR HTML is byte-identical across UTC, Asia/Kolkata, and America/New_York runtimes", () => {
  const baseProps = {
    businessId: "d29a5794-0e48-4aec-b0df-f491155409f0",
    businessTimezone: "Asia/Kolkata",
    primaryOwnerId: "a0d17000-0000-4000-8000-000000000001",
    isOwner: true,
    initialMembers: [
      {
        id: "member-1",
        business_id: "d29a5794-0e48-4aec-b0df-f491155409f0",
        user_id: "a0d17000-0000-4000-8000-000000000001",
        role: "owner",
        display_name: "Audit Owner",
        job_title: null,
        counter_label: null,
        is_active: true,
        is_accepting_queue: true,
        email: "audit.owner@example.invalid",
      },
    ],
    initialInvites: [
      {
        id: "invite-1",
        email: "audit.staff@example.invalid",
        role: "staff",
        status: "accepted",
        expires_at: BOUNDARY_EXPIRES_AT,
        created_at: "2026-12-25T22:08:25.865Z",
      },
      {
        id: "invite-2",
        email: "pending.staff@example.invalid",
        role: "staff",
        status: "pending",
        expires_at: "2026-01-01T00:00:00.000Z",
        created_at: "2025-12-25T00:00:00.000Z",
      },
    ],
  };

  const utcHtml = renderTeamManagerInTimezone("UTC", baseProps);
  const istHtml = renderTeamManagerInTimezone("Asia/Kolkata", baseProps);
  const nyHtml = renderTeamManagerInTimezone("America/New_York", baseProps);

  assert.equal(utcHtml, istHtml);
  assert.equal(utcHtml, nyHtml);
  assert.match(utcHtml, />2 Jan 2027</);
  assert.match(utcHtml, />1 Jan 2026</);

  const fallbackUtcHtml = renderTeamManagerInTimezone("UTC", {
    ...baseProps,
    businessTimezone: undefined,
  });
  const fallbackIstHtml = renderTeamManagerInTimezone("Asia/Kolkata", {
    ...baseProps,
    businessTimezone: undefined,
  });

  assert.equal(fallbackUtcHtml, fallbackIstHtml);
  assert.match(fallbackUtcHtml, />1 Jan 2027</);
});
