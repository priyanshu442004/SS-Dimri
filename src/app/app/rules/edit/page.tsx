import { BookOpenCheck, Plus } from "lucide-react";
import { requireCapability } from "@/lib/session";
import { rulesContent, ruleLineText, sectionHeading } from "@/lib/services/rules-content";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, Notice, PageHeader } from "@/components/ui";
import { removeRuleSectionAction, resetRuleSectionAction, saveRuleSectionAction } from "../actions";
import { RuleSectionForm } from "../edit-forms";

export const metadata = { title: "Edit office rules" };

/**
 * Administrators add a rule section or rewrite any section of the Office rules (client, 4 Dec 2026).
 * The page and the PDF show the new text; everyone is asked to accept the rules again.
 */
export default async function EditRulesPage() {
  const ctx = await requireCapability("org.manage");
  const c = await rulesContent(ctx.organization.id, ctx.organization.tradeName, ctx.organization.timezone);

  return (
    <>
      <PageHeader icon={<BookOpenCheck />} title="Edit or add office rules" back={{ href: "/app/rules", label: "Office rules" }}
        description="Change the text of any section, or add a new one. Everyone is asked to read and accept the rules again after a change." />
      <div className="max-w-3xl space-y-4">
        <Notice tone="info">
          This changes the <strong>text</strong> people read. Times, fines and limits the ERP calculates with are set in Settings → Leave &amp; timing policy.
          A rewritten standard section stops following those values until you reset it.
        </Notice>
        <Card title="Add a new rule section" icon={<Plus className="size-4" />}>
          <RuleSectionForm action={saveRuleSectionAction} submit="Add rule section" />
        </Card>
        {c.sections.map((s, i) => (
          <Card key={s.key} title={sectionHeading(i, s.title)}
            actions={<span className="flex items-center gap-2">
              {s.edited && <Badge tone="warn">Edited</Badge>}
              {s.custom && <Badge tone="brand">Added</Badge>}
              {s.edited && <ActionButton action={resetRuleSectionAction.bind(null, s.key)} confirm="Go back to the standard text of this section?" variant="ghost">Reset</ActionButton>}
              {s.custom && <ActionButton action={removeRuleSectionAction.bind(null, s.key)} confirm="Remove this rule section?" variant="danger">Remove</ActionButton>}
            </span>}>
            <details data-testid={`rule-section-${s.key}`}>
              <summary className="cursor-pointer text-sm font-medium text-brand-700">Edit this section ({s.points.length} {s.points.length === 1 ? "rule" : "rules"})</summary>
              <div className="mt-3">
                <RuleSectionForm action={saveRuleSectionAction} sectionKey={s.key} title={s.title} text={s.points.map(ruleLineText).join("\n")} submit="Save section" />
              </div>
            </details>
          </Card>
        ))}
      </div>
    </>
  );
}
