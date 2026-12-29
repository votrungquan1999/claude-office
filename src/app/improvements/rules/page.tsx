import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireOwner } from "@/lib/require-owner";
import { ImprovementKind } from "@/shared/improvements";
import { readCleanup, readImprovements } from "../read-improvements";
import { RulesList } from "./RulesList";

/**
 * Where the owner reads the prepared list that shortens the rules, comments on its lines and answers it as a whole.
 * @returns The page; without a list the visitor is sent to the improvements page.
 */
export default async function RulesPage() {
  if (!(await requireOwner(await headers()))) {
    redirect("/sign-in?next=%2Fimprovements%2Frules");
  }
  const cleanup = await readCleanup();
  if (!cleanup) redirect("/improvements");
  const rules = (await readImprovements([ImprovementKind.CleanupLine]))
    .filter((item) => item.line?.listId === cleanup.itemId)
    .sort((a, b) => (a.line?.place ?? 0) - (b.line?.place ?? 0));
  return <RulesList item={cleanup} rules={rules} />;
}
