import type { PropsWithChildren, ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

function Providers({ children, route = "/" }: PropsWithChildren<{ route?: string }>) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
      mutations: {
        retry: false,
      },
    },
  });

  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        {children}
      </MemoryRouter>
    </QueryClientProvider>
  );
}

export function renderWithProviders(ui: ReactElement, route?: string) {
  return render(ui, {
    wrapper: ({ children }) => <Providers route={route}>{children}</Providers>,
  });
}

// A list GET answers with `body`; any DELETE succeeds; anything else fails the test.
export function listAndDeleteFetch(listPath: string, body: unknown) {
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url.endsWith(listPath) && method === "GET") {
      return Promise.resolve(new Response(JSON.stringify(body)));
    }

    if (method === "DELETE") {
      return Promise.resolve(new Response(null, { status: 204 }));
    }

    return Promise.reject(new Error(`Unhandled ${method} ${url}`));
  };
}

// Async onClick rejections surface as a Node unhandledRejection, not a jsdom event.
export function watchUnhandledRejections() {
  const reasons: unknown[] = [];
  const onRejection = (reason: unknown) => {
    reasons.push(reason);
  };
  process.on("unhandledRejection", onRejection);

  return {
    reasons,
    stop: async () => {
      // Give any unhandled rejection a tick to surface.
      await new Promise((resolve) => setTimeout(resolve, 0));
      process.off("unhandledRejection", onRejection);
    },
  };
}
