import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createAdminServiceClient, getAdminContext } from "../../../../../utils/supabase/admin";

const definitions = {
  programmes: { table: "programs", fields: ["title", "slug", "summary", "description", "status"], required: ["title", "slug"] },
  events: { table: "events", fields: ["title", "slug", "description", "starts_at", "ends_at", "location", "registration_url", "status"], required: ["title", "slug"] },
  news: { table: "news", fields: ["title", "slug", "excerpt", "body", "status", "published_at"], required: ["title", "slug"] },
  impact: { table: "impact_metrics", fields: ["metric_name", "metric_value", "unit", "period_start", "period_end", "source_note", "verified", "entry_type", "adjustment_reason", "adjusts_source_type", "adjusts_source_id", "adjusts_source_label"], required: ["metric_name"] },
} as const;

type Section = keyof typeof definitions;

async function getDefinition(params: Promise<{ section: string }>) {
  const { section } = await params;
  if (!Object.prototype.hasOwnProperty.call(definitions, section)) return null;
  return definitions[section as Section];
}

async function authorised() {
  const admin = await getAdminContext();
  if (!admin) return null;
  return admin;
}

function pickFields(input: Record<string, unknown>, allowed: readonly string[]) {
  const output: Record<string, unknown> = {};
  for (const field of allowed) {
    if (Object.prototype.hasOwnProperty.call(input, field)) output[field] = input[field];
  }
  return output;
}


function canonicalMetricKey(value: string) {
  const key = value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (key === "communities_reached" || key === "communities_engaged") return "communities_engaged";
  if (key === "activities_held" || key === "activities_documented") return "activities_documented";
  return key;
}

async function validateAdjustment(supabase: ReturnType<typeof createAdminServiceClient>, input: Record<string, unknown>, values: Record<string, unknown>) {
  if (values.entry_type !== "adjustment") {
    values.adjustment_reason = null;
    values.adjusts_source_type = null;
    values.adjusts_source_id = null;
    values.adjusts_source_label = null;
    return null;
  }
  if (typeof input.adjustment_source !== "string" || !input.adjustment_source.includes(":")) {
    return "Select the original impact record being corrected.";
  }
  if (typeof input.adjustment_reason !== "string" || !input.adjustment_reason.trim()) {
    return "Explain why this adjustment is needed.";
  }
  const [sourceType, sourceId] = input.adjustment_source.split(":");
  if (!["field_story", "admin_metric"].includes(sourceType) || !sourceId) return "The selected source record is invalid.";
  const metricKey = canonicalMetricKey(String(values.metric_name ?? ""));
  let label = "";
  if (sourceType === "admin_metric") {
    const { data, error } = await supabase.from("impact_metrics").select("id, metric_name, verified, metric_value").eq("id", sourceId).single();
    if (error || !data) return "The selected original admin impact record could not be found.";
    if (!data.verified || data.metric_value == null) return "Choose a verified original impact record that contributes to the published total.";
    if (canonicalMetricKey(data.metric_name) !== metricKey) return "Choose an original record for the same impact metric.";
    label = data.metric_name;
  } else {
    if (metricKey === "communities_engaged") return "Community totals are location-based. Select an admin impact record for a community adjustment.";
    const { data, error } = await supabase.from("field_stories").select("id, title, people_reached, people_screened, status").eq("id", sourceId).single();
    if (error || !data) return "The selected field story could not be be found.";
    if (data.status !== "published") return "Only published field stories can be adjusted.";
    if (metricKey === "people_reached" && data.people_reached == null) return "That field story has no people-reached figure to correct.";
    if (metricKey === "people_screened" && data.people_screened == null) return "That field story has no people-screened figure to correct.";
    if (metricKey !== "people_reached" && metricKey !== "people_screened" && metricKey !== "activities_documented") return "That field story cannot be used for this metric.";
    label = data.title;
  }
  values.adjustment_reason = input.adjustment_reason.trim();
  values.adjusts_source_type = sourceType;
  values.adjusts_source_id = sourceId;
  values.adjusts_source_label = label;
  return null;
}

function refreshContent(section: string) {
  revalidatePath("/admin");
  revalidatePath(`/admin/${section}`);
  // All public CMS content is rendered from the live database.
  // Revalidate the homepage for programmes, news and impact metrics.
  revalidatePath("/", "page");
  if (section === "programmes") revalidatePath("/programmes/[slug]", "page");
  if (section === "events") revalidatePath("/events", "page");
}

export async function POST(request: Request, { params }: { params: Promise<{ section: string }> }) {
  const admin = await authorised();
  if (!admin) return NextResponse.json({ error: "Administrator access required." }, { status: 403 });
  const definition = await getDefinition(params);
  if (!definition) return NextResponse.json({ error: "Unknown content section." }, { status: 404 });

  let input: Record<string, unknown>;
  try { input = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  const values = pickFields(input, definition.fields);
  for (const field of definition.required) {
    if (typeof values[field] !== "string" || !(values[field] as string).trim()) {
      return NextResponse.json({ error: `${field.replaceAll("_", " ")} is required.` }, { status: 400 });
    }
  }
  if (definition.table === "news" && values.status === "published" && !values.published_at) {
    values.published_at = new Date().toISOString();
  }

  const supabase = createAdminServiceClient();
  if (definition.table === "impact_metrics") {
    const adjustmentError = await validateAdjustment(supabase, input, values);
    if (adjustmentError) return NextResponse.json({ error: adjustmentError }, { status: 400 });
  }
  const { data, error } = await supabase.from(definition.table).insert(values).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  refreshContent((await params).section);
  return NextResponse.json({ item: data }, { status: 201 });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ section: string }> }) {
  const admin = await authorised();
  if (!admin) return NextResponse.json({ error: "Administrator access required." }, { status: 403 });
  const definition = await getDefinition(params);
  if (!definition) return NextResponse.json({ error: "Unknown content section." }, { status: 404 });

  let input: Record<string, unknown>;
  try { input = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  if (typeof input.id !== "string" || !input.id) return NextResponse.json({ error: "A record ID is required." }, { status: 400 });
  const values = pickFields(input, definition.fields);
  if (definition.table === "news" && values.status === "published" && !values.published_at) {
    values.published_at = new Date().toISOString();
  }

  const supabase = createAdminServiceClient();
  if (definition.table === "impact_metrics") {
    const adjustmentError = await validateAdjustment(supabase, input, values);
    if (adjustmentError) return NextResponse.json({ error: adjustmentError }, { status: 400 });
  }
  const { data, error } = await supabase.from(definition.table).update(values).eq("id", input.id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  refreshContent((await params).section);
  return NextResponse.json({ item: data });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ section: string }> }) {
  const admin = await authorised();
  if (!admin) return NextResponse.json({ error: "Administrator access required." }, { status: 403 });
  const definition = await getDefinition(params);
  if (!definition) return NextResponse.json({ error: "Unknown content section." }, { status: 404 });

  let input: Record<string, unknown>;
  try { input = await request.json(); } catch { return NextResponse.json({ error: "Invalid request body." }, { status: 400 }); }
  if (typeof input.id !== "string" || !input.id) return NextResponse.json({ error: "A record ID is required." }, { status: 400 });

  const supabase = createAdminServiceClient();
  const { error } = await supabase.from(definition.table).delete().eq("id", input.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  refreshContent((await params).section);
  return NextResponse.json({ success: true });
}
