/**
 * {{resource_name}}: a workflow. The `steps` in tapaworker.resource.yaml define the `run` action; the SDK executes
 * them in order (templates like {{ input.name }} are data lookups, never code). This file only implements the
 * helper actions the steps call with `action:<id>`. Steps of the form `<resource>@<range>#<action>` call other
 * registry resources through the platform (locally: tapaworker.mocks.json, or mocks in tests).
 */
import { Resource, TapaworkerError, z } from "@tapaworker/resource-sdk";

const titleCase = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");

export function toE164(phone: string, countryCode: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) return `+${digits}`;
  if (trimmed.startsWith("00")) return `+${digits.slice(2)}`;
  const national = digits.replace(/^0+/, "");
  if (national.length < 6) throw new TapaworkerError("INVALID_INPUT", "phone does not look like a phone number");
  return `${countryCode}${national}`;
}

export default Resource.create({
  actions: {
    normalise_lead: {
      description: "Trims and capitalises the name and converts the phone number to E.164.",
      input: z
        .object({
          name: z.string().min(1).max(200),
          phone: z.string().min(5).max(30),
          country_code: z.string().regex(/^\+[1-9][0-9]{0,3}$/).default("+91"),
        })
        .strict(),
      output: z.object({ name: z.string(), first_name: z.string(), phone: z.string() }),
      execute(input) {
        const name = titleCase(input.name);
        if (!name) throw new TapaworkerError("INVALID_INPUT", "name is empty");
        return { name, first_name: name.split(" ")[0]!, phone: toE164(input.phone, input.country_code) };
      },
    },
    compose_greeting: {
      description: "Builds a greeting with the contact's first name, welcoming back known contacts.",
      input: z
        .object({
          first_name: z.string().nullable().optional(),
          fallback_name: z.string().min(1),
          known: z.boolean().nullable().optional(),
        })
        .strict(),
      output: z.object({ greeting: z.string(), known_contact: z.boolean() }),
      execute(input) {
        const known = input.known === true && Boolean(input.first_name);
        return known
          ? { greeting: `Welcome back, ${input.first_name}! How can we help today?`, known_contact: true }
          : { greeting: `Hi ${input.fallback_name}, thanks for reaching out! How can we help?`, known_contact: false };
      },
    },
  },
});
