import { publishedPortHref } from "@/lib/port-links";

/** Published ports link to where they are reachable; anything else stays plain text. */
export function PortLinks({ ports, engineHost }: { engineHost?: string | null; ports: string | null | undefined }) {
  if (!ports || ports === "—") {
    return <span>—</span>;
  }

  return (
    <div className="flex flex-col gap-0.5">
      {ports.split(", ").map((part, index) => {
        const href = publishedPortHref(part, engineHost ?? null);

        if (!href) {
          return <span key={index}>{part}</span>;
        }

        return (
          <a
            key={index}
            href={href}
            target="_blank"
            rel="noreferrer"
            title={href}
            className="text-link hover:underline"
          >
            {part}
          </a>
        );
      })}
    </div>
  );
}
