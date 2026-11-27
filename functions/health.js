export async function onRequestGet() {
  return new Response(JSON.stringify({ ok: true, stage: "placeholder" }), { headers: { "content-type": "application/json" } });
}
