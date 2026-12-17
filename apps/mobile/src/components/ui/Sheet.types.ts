import type { ReactNode } from "react";

export interface SheetProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly detents?: readonly [number, number];
  readonly onClose: () => void;
}
