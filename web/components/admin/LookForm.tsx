"use client";

import { useId, useState } from "react";
import type { SaveResult } from "@/components/admin/ContentForm";
import { Button, FieldErrors } from "@/components/admin/ui";
import {
  LOOK_CHOICE_FIELDS,
  LOOK_SWITCH_FIELDS,
  lookChanges,
  lookValues,
  todaysChoice,
} from "@/lib/admin/look-fields";
import type { Look } from "@/lib/public/look";

const GROUP = "rounded-lg border border-line p-4";
const OPTION = "flex min-h-11 items-center gap-3";
const TODAY = "font-mono text-xs uppercase text-muted";

type Errors = Record<string, string[]>;

function Problem({ id, messages }: { id?: string; messages?: string[] }) {
  if (!id) return null;
  return (
    <div id={id}>
      <FieldErrors messages={messages} />
    </div>
  );
}

export function LookFormView({
  prefix,
  values,
  errors,
  onChange,
  onSubmit,
}: {
  prefix: string;
  values: Look;
  errors: Errors;
  onChange: (name: keyof Look, value: string | boolean) => void;
  onSubmit: () => void;
}) {
  const problem = (name: string) => (errors[name]?.length ? `${prefix}-${name}-error` : undefined);
  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {LOOK_CHOICE_FIELDS.map((field) => (
        <fieldset key={field.name} className={GROUP} aria-describedby={problem(field.name)}>
          <legend className="px-1 font-bold">{field.label}</legend>
          {field.options.map(([value, label]) => (
            <label key={value} className={OPTION}>
              <input
                type="radio"
                className="size-5"
                name={`${prefix}-${field.name}`}
                value={value}
                checked={values[field.name] === value}
                onChange={() => onChange(field.name, value)}
              />
              <span>{label}</span>
              {value === todaysChoice(field) && <span className={TODAY}>Today&apos;s look</span>}
            </label>
          ))}
          <Problem id={problem(field.name)} messages={errors[field.name]} />
        </fieldset>
      ))}

      <fieldset className={GROUP}>
        <legend className="px-1 font-bold">Parts of the page</legend>
        {LOOK_SWITCH_FIELDS.map((field) => (
          <div key={field.name}>
            <label className={OPTION}>
              <input
                type="checkbox"
                className="size-5"
                checked={values[field.name]}
                aria-invalid={errors[field.name]?.length ? true : undefined}
                aria-describedby={problem(field.name)}
                onChange={(event) => onChange(field.name, event.target.checked)}
              />
              <span>{field.label}</span>
              <span className={TODAY}>Today&apos;s look: on</span>
            </label>
            <Problem id={problem(field.name)} messages={errors[field.name]} />
          </div>
        ))}
      </fieldset>

      <Button type="submit" variant="primary">
        Save look
      </Button>
    </form>
  );
}

export function LookForm({
  draft,
  onSave,
}: {
  draft: Record<string, unknown>;
  onSave: (changes: Record<string, string | boolean>) => Promise<SaveResult>;
}) {
  const prefix = useId();
  const [values, setValues] = useState<Look>(() => lookValues(draft));
  const [errors, setErrors] = useState<Errors>({});
  return (
    <LookFormView
      prefix={prefix}
      values={values}
      errors={errors}
      onChange={(name, value) => setValues({ ...values, [name]: value })}
      onSubmit={async () => {
        const result = await onSave(lookChanges(values));
        setErrors(result.fields);
      }}
    />
  );
}
