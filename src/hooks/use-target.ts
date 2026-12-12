import { createContext, useContext } from "react";
export const TargetContext = createContext("");
export function useTargetKey<T extends readonly unknown[]>(key: T) {
  const scope = useContext(TargetContext);
  return scope ? [...key, scope] : key;
}

export const TargetLabel = createContext("");
