"use client";

import { useState } from "react";
import { useAdmin } from "@/components/admin/AdminApp";
import { Notice } from "@/components/admin/ui";
import { api, describeError } from "@/lib/admin/api";

export function AutoBuildSwitch({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (next: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5"
          checked={on}
          disabled={busy}
          aria-describedby="auto-build-hint"
          onChange={async (event) => {
            setBusy(true);
            setError("");
            try {
              await onChange(event.target.checked);
            } catch (failure) {
              setError(describeError(failure));
            } finally {
              setBusy(false);
            }
          }}
        />
        <span className="font-bold">Build the site automatically after publishing</span>
      </label>
      <p id="auto-build-hint" className="text-sm text-muted">
        When off, published changes wait until you press &quot;Build the site now&quot;.
      </p>
      <Notice kind="error">{error}</Notice>
    </div>
  );
}

export function AutoBuildCard() {
  const { deploy, refreshCache } = useAdmin();
  if (!deploy) return <p className="text-muted">Loading…</p>;
  return (
    <AutoBuildSwitch
      on={deploy.auto_build !== false}
      onChange={async (next) => {
        await api.patch("/deploy/auto", { auto_build: next });
        await refreshCache();
      }}
    />
  );
}
