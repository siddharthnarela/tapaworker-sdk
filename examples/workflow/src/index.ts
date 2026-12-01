import { Resource, errors, z } from "@tapaworker/resource-sdk";

// The `run` action has no handler: the SDK executes the manifest's `steps`, calling the
// local actions below in process and crm-lookup through ctx.resources.invoke.

const HOT_WORDS = ["today", "urgent", "quote", "price", "buy", "budget", "asap", "demo"];
const COLD_WORDS = ["later", "just looking", "student", "free", "unsubscribe"];

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

export default Resource.create({
  id: "lead-intake-workflow",
  actions: {
    normalise_lead: {
      description: "Trims and title-cases the name and converts the phone number to E.164.",
      input: z.object({ name: z.string(), phone: z.string() }),
      output: z.object({ name: z.string(), first_name: z.string(), phone: z.string() }),
      execute(input, ctx) {
        const name = titleCase(input.name.trim().replace(/\s+/g, " "));
        if (!name) throw errors.invalidInput("name is empty");
        const digits = input.phone.replace(/[^\d+]/g, "");
        const cc = String(ctx.config.get("default_country_code", "91"));
        let phone: string;
        if (digits.startsWith("+")) phone = digits;
        else if (digits.startsWith("00")) phone = `+${digits.slice(2)}`;
        else phone = `+${cc}${digits.replace(/^0+/, "")}`;
        if (!/^\+\d{8,15}$/.test(phone)) throw errors.invalidInput(`Not a phone number: ${input.phone}`);
        return { name, first_name: name.split(" ")[0]!, phone };
      },
    },
    score_lead: {
      description: "Scores the lead's buying intent from their message.",
      input: z.object({ message: z.string().nullish() }),
      output: z.object({ score: z.number().int(), tier: z.enum(["hot", "warm", "cold"]) }),
      execute(input) {
        const text = (input.message ?? "").toLowerCase();
        let score = 40;
        for (const w of HOT_WORDS) if (text.includes(w)) score += 15;
        for (const w of COLD_WORDS) if (text.includes(w)) score -= 20;
        score = Math.max(0, Math.min(100, score));
        const tier: "hot" | "warm" | "cold" = score >= 70 ? "hot" : score >= 40 ? "warm" : "cold";
        return { score, tier };
      },
    },
    compose_greeting: {
      description: "Writes the opening line for the Worker.",
      input: z.object({ first_name: z.string(), known_first_name: z.string().nullish(), tier: z.enum(["hot", "warm", "cold"]) }),
      output: z.object({ greeting: z.string(), tier: z.enum(["hot", "warm", "cold"]), known_contact: z.boolean() }),
      execute(input, ctx) {
        const company = String(ctx.config.get("company_name", "our team"));
        const known = Boolean(input.known_first_name);
        const name = input.known_first_name || input.first_name;
        const greeting = known
          ? `Hi ${name}, good to hear from you again. This is ${company}.`
          : `Hi ${name}, thanks for reaching out to ${company}.`;
        const nudge = input.tier === "hot" ? " I can get you a quote right away." : "";
        return { greeting: greeting + nudge, tier: input.tier, known_contact: known };
      },
    },
  },
});
