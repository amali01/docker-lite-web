import { Box, Image as ImageIcon, HardDrive, Network, Server } from "lucide-react";
import { Link } from "react-router-dom";
import { StatCard } from "@/components/StatCard";
import { ReadError } from "@/components/Inventory";
import { useEngineInfo } from "@/hooks/use-engine";
import { useContainers } from "@/hooks/use-containers";
import { useImages } from "@/hooks/use-images";
import { useVolumes } from "@/hooks/use-volumes";
import { useNetworks } from "@/hooks/use-networks";
import { ContainerInventory } from "./Containers";

export default function Dashboard() {
  const engineQuery = useEngineInfo();
  const containers = useContainers();
  const images = useImages();
  const volumes = useVolumes();
  const networks = useNetworks();
  const engine = engineQuery.data;
  const statuses = (["running", "stopped", "paused", "restarting"] as const)
    .map((status) => ({
      status,
      count: containers.data?.filter((c) => c.status === status).length ?? 0,
    }))
    .filter((s) => s.count);
  const tiles = [
    {
      label: "Containers",
      query: containers,
      icon: Box,
      description: statuses.map((s) => s.count + " " + s.status).join(" · ") || "On this engine",
    },
    { label: "Images", query: images, icon: ImageIcon, description: "Image cache" },
    { label: "Volumes", query: volumes, icon: HardDrive, description: "Persistent data" },
    {
      label: "Networks",
      query: networks,
      icon: Network,
      description:
        networks.data?.every((n) => n.containers !== null)
          ? networks.data.filter((n) => n.containers).length + " in use"
          : "Docker networks",
    },
  ];
  return (
    <div className="page dashboard">
      <header className="page-header">
        <div>
          <h1>Dashboard</h1>
          {engine && (
            <p>
              Docker Engine v{engine.dockerVersion} · API v{engine.apiVersion}
            </p>
          )}
        </div>
        {engine && (
          <details className="system-info">
            <summary>
              <Server size={16} />
              System Information
            </summary>
            <dl>
              {Object.entries({
                "OS / Arch": engine.os + " / " + engine.arch,
                Kernel: engine.kernelVersion,
                CPUs: engine.cpus,
                Memory: engine.totalMemory,
                "Storage driver": engine.storageDriver,
                "Docker root": engine.rootDir,
              }).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
      </header>
      {engineQuery.error ? (
        <ReadError resource="engine" retry={engineQuery.refetch} updated={engineQuery.dataUpdatedAt} />
      ) : !engine && !engineQuery.isLoading ? (
        <p>Engine information unavailable</p>
      ) : null}
      <div className="metrics">
        {tiles.map(({ label, query, icon, description }) => (
          <div key={label}>
            <Link aria-label={"View all " + label.toLowerCase()} to={"/" + label.toLowerCase()}>
              <StatCard
                label={label}
                icon={icon}
                value={query.data?.length ?? "—"}
                subtitle={query.error ? "Refresh failed" : description}
                accent={label === "Containers"}
              />
            </Link>
            {query.error && (
              <button className="retry" onClick={() => void query.refetch()}>
                Retry {label}
              </button>
            )}
          </div>
        ))}
      </div>
      <section>
        <ContainerInventory dashboard />
      </section>
    </div>
  );
}
