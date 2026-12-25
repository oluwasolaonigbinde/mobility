export const driverEarningsStatus = {
  available: { label: "Ready", tone: "green" },
  on_hold: { label: "On hold", tone: "amber" },
  being_sent: { label: "Being sent", tone: "amber" },
  paid: { label: "Paid", tone: "green" },
  pending: { label: "Being checked", tone: "amber" },
  voided: { label: "Cancelled", tone: "coral" },
  reversed: { label: "Deduction", tone: "default" },
} as const;
