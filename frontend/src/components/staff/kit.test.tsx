import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DepartmentNames, StatusChip } from "./chips";
import { DataTable, TableToolbar } from "./data-table";
import { ListFoot } from "./list-foot";
import { FiguresBand } from "./figures-band";
import { RecordHeader } from "./record-header";
import { RouteLine } from "./route-line";
import {
  BelongsTo,
  Empty,
  FiguresSkeleton,
  ListSkeleton,
  NoWorkspace,
  TableSkeleton,
  Unavailable,
} from "./states";
import { ToastProvider, useToast } from "./toast";

describe("FiguresBand", () => {
  it("shows a zero as a figure and a failed read as Unavailable without its note", () => {
    render(
      <FiguresBand
        label="This month"
        figures={[
          { label: "Active campaigns", value: 0 },
          { label: "Owed to drivers", value: undefined, note: "₦5 on hold" },
          { label: "Received", value: "₦1,000", note: "this month" },
        ]}
      />,
    );
    const band = screen.getByRole("region", { name: "This month" });
    expect(within(band).getByText("0")).toHaveAttribute("data-figure");
    expect(within(band).getByText("Unavailable")).toHaveAttribute("data-unavailable");
    expect(within(band).queryByText("₦5 on hold")).toBeNull();
    expect(within(band).getByText("this month")).toBeVisible();
  });
});

describe("RouteLine", () => {
  it("marks the current stop, links stops with a list and shows an unread count", () => {
    render(
      <RouteLine
        label="Campaigns by stage"
        stops={[
          { name: "In review", count: 3, href: "/admin/campaigns?tab=needs-review", state: "done" },
          { name: "Active", count: null, state: "current", note: "today" },
          { name: "Ended", count: 0 },
        ]}
      />,
    );
    const route = screen.getByRole("list", { name: "Campaigns by stage" });
    const stops = within(route).getAllByRole("listitem");
    expect(stops[1]).toHaveAttribute("aria-current", "step");
    expect(stops[0]).not.toHaveAttribute("aria-current");
    expect(within(route).getByRole("link", { name: /In review/ })).toHaveAttribute(
      "href",
      "/admin/campaigns?tab=needs-review",
    );
    expect(within(stops[1]!).getByText("Unavailable")).toBeVisible();
    expect(within(stops[2]!).getByText("0")).toBeVisible();
    expect(within(route).getByText("today")).toBeVisible();
  });
});

describe("DataTable", () => {
  const columns = [
    { key: "name", header: "Name", cell: (row: { name: string }) => row.name },
    {
      key: "when",
      header: "When",
      sortHref: "?sort=when",
      sorted: "descending" as const,
      cell: () => "Today",
    },
  ];

  it("is a captioned table with stacked labels and a sort control only where sortable", () => {
    render(
      <DataTable
        caption="Staff"
        columns={columns}
        rows={[{ name: "Efe" }]}
        rowKey={(r) => r.name}
        empty="None"
      />,
    );
    const table = screen.getByRole("table", { name: "Staff" });
    expect(within(table).getByRole("columnheader", { name: "Name" })).not.toHaveAttribute(
      "aria-sort",
    );
    expect(within(table).getByRole("columnheader", { name: /When/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(within(table).getAllByRole("link")).toHaveLength(1);
    const cells = within(table).getAllByRole("cell");
    expect(cells[0]).not.toHaveAttribute("data-label");
    expect(cells[1]).toHaveAttribute("data-label", "When");
    expect(table).toHaveAttribute("data-stack", "labels");
  });

  it("can ask for one compact line per row on phones", () => {
    render(
      <DataTable
        caption="Activity"
        stack="compact"
        columns={columns}
        rows={[{ name: "Efe" }]}
        rowKey={(r) => r.name}
        empty="None"
      />,
    );
    expect(screen.getByRole("table", { name: "Activity" })).toHaveAttribute(
      "data-stack",
      "compact",
    );
  });

  it("keeps each cell's content in one element, so a phone puts it beside its label", () => {
    render(
      <DataTable
        caption="Reviews"
        columns={[
          { key: "name", header: "Name", cell: () => "Ada" },
          {
            key: "what",
            header: "Review",
            cell: () => (
              <>
                Car<span>KJA-123</span>
              </>
            ),
          },
          { key: "due", header: "Review by", cell: () => null },
        ]}
        rows={[{}]}
        rowKey={() => "1"}
        empty="None"
      />,
    );
    const [, what, due] = screen.getAllByRole("cell");
    expect(what!.childNodes).toHaveLength(1);
    // The stylesheet hides a cell whose one element is empty.
    expect(due!.firstElementChild).toBeEmptyDOMElement();
  });

  it("puts every action column last, in the header and in each row", () => {
    render(
      <DataTable
        caption="Payouts"
        stack="rows"
        columns={[
          { key: "action", header: "Action", cell: (row: { id: string }) => `Open ${row.id}` },
          { key: "pay", header: "Pay", phone: "action", cell: () => "Pay" },
          { key: "name", header: "Name", cell: (row: { id: string }) => row.id },
          { key: "amount", header: "Amount", cell: () => "₦5,000" },
        ]}
        rows={[{ id: "A" }, { id: "B" }]}
        rowKey={(row) => row.id}
        empty="None"
      />,
    );
    const table = screen.getByRole("table", { name: "Payouts" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((th) => th.textContent),
    ).toEqual(["Name", "Amount", "Action", "Pay"]);
    const firstRow = within(table).getAllByRole("row")[1]!;
    const cells = within(firstRow).getAllByRole("cell");
    expect(cells.map((td) => td.textContent)).toEqual(["A", "₦5,000", "Open A", "Pay"]);
    expect(cells.map((td) => td.getAttribute("data-part"))).toEqual([
      "lead",
      "amount",
      "action",
      "action",
    ]);
  });

  it("leaves out an action column that no row fills", () => {
    render(
      <DataTable
        caption="Staff"
        columns={[
          { key: "actions", header: "Action", cell: () => null },
          { key: "name", header: "Name", cell: (row: { name: string }) => row.name },
          { key: "role", header: "Role", cell: () => "Finance" },
        ]}
        rows={[{ name: "Efe" }]}
        rowKey={(row) => row.name}
        empty="None"
      />,
    );
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Name",
      "Role",
    ]);
    expect(screen.getAllByRole("cell")).toHaveLength(2);
  });

  it("shows the empty state instead of an empty table", () => {
    render(
      <DataTable
        caption="Staff"
        columns={columns}
        rows={[]}
        rowKey={() => ""}
        empty={<Empty>No staff.</Empty>}
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("No staff.")).toBeVisible();
  });
});

describe("TableToolbar", () => {
  it("is a GET search form keeping hidden values, filters and dates", () => {
    render(
      <TableToolbar
        label="Filter staff"
        q="Okafor"
        searchLabel="Name or email"
        filters={[
          {
            name: "department",
            label: "Department",
            value: "finance",
            options: [
              { value: "", label: "All" },
              { value: "finance", label: "Finance" },
            ],
          },
        ]}
        dateRange={{ from: "2026-12-01" }}
        clearHref="/admin/administration"
        hidden={{ tab: "staff" }}
      />,
    );
    const form = screen.getByRole("search", { name: "Filter staff" });
    expect(within(form).getByLabelText("Name or email")).toHaveValue("Okafor");
    expect(within(form).getByLabelText("Department")).toHaveValue("finance");
    // Named by the label alone, not the label plus every option.
    expect(within(form).getByRole("combobox", { name: "Department" })).toBeVisible();
    expect(within(form).getByLabelText("From")).toHaveValue("2026-12-01");
    expect(form.querySelector('input[name="tab"]')).toHaveValue("staff");
    expect(within(form).getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/admin/administration",
    );
  });

  it("keeps the dates behind Filters on a phone, open when one is set", () => {
    const { unmount } = render(<TableToolbar label="Filter" dateRange={{}} />);
    const toggle = screen.getByRole("button", { name: "Filters" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByLabelText("To").closest(".staff-toolbar-more")).not.toBeNull();
    unmount();
    render(<TableToolbar label="Filter" dateRange={{ to: "2026-12-06" }} />);
    expect(screen.getByRole("button", { name: "Filters" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("leaves out the search box, dates and Clear when not asked for", () => {
    render(<TableToolbar label="Filter" />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByLabelText("From")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "Search" })).toBeVisible();
  });

  it("applies each change at once when asked, with no Show button", () => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    render(
      <TableToolbar
        label="Filter activity"
        autoApply
        filters={[
          {
            name: "department",
            label: "Department",
            options: [
              { value: "", label: "All departments" },
              { value: "finance", label: "Finance" },
            ],
          },
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Department"), { target: { value: "finance" } });
    expect(submit).toHaveBeenCalledTimes(1);
    submit.mockRestore();
  });

  it("leaves a typed search to its button while dropdowns still apply at once", () => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    render(
      <TableToolbar
        label="Find drivers"
        autoApply
        q=""
        searchLabel="Name"
        filters={[
          {
            name: "status",
            label: "Status",
            options: [
              { value: "", label: "All" },
              { value: "applied", label: "Applied" },
            ],
          },
        ]}
      />,
    );
    // Applying each keystroke would reload the page and drop the letters typed after it.
    fireEvent.change(screen.getByRole("searchbox", { name: "Name" }), { target: { value: "e" } });
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Search" })).toHaveAttribute("type", "submit");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "applied" } });
    expect(submit).toHaveBeenCalledTimes(1);
    submit.mockRestore();
  });
});

describe("states", () => {
  it("names the owning department and offers the way home", () => {
    render(
      <BelongsTo
        departments={["finance"]}
        home={{ href: "/admin/operations", label: "Operations" }}
      />,
    );
    expect(screen.getByRole("heading", { name: "This belongs to Finance" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Go to Operations/ })).toHaveAttribute(
      "href",
      "/admin/operations",
    );
  });

  it("covers no workspace, unavailable, empty and loading", () => {
    render(
      <>
        <BelongsTo departments={["super_admin"]} />
        <NoWorkspace />
        <Unavailable what="jobs" retryHref="/admin" />
        <Unavailable what="quotes" />
        <TableSkeleton rows={2} />
        <FiguresSkeleton count={2} />
        <ListSkeleton />
      </>,
    );
    expect(screen.getByRole("heading", { name: "This belongs to Super Admin" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "You aren't in a department yet" })).toBeVisible();
    expect(screen.getByText("Ask a Super Admin to add you.")).toBeVisible();
    const [first, second] = screen.getAllByRole("alert");
    expect(first).toHaveTextContent("Couldn't load jobs.");
    expect(within(first!).getByRole("link", { name: "Try again" })).toHaveAttribute(
      "href",
      "/admin",
    );
    expect(second).toHaveTextContent("Couldn't load quotes.");
    expect(within(second!).queryByRole("link")).toBeNull();
    expect(screen.getAllByRole("status", { name: "Loading" })).toHaveLength(3);
  });
});

describe("RecordHeader", () => {
  it("shows the title, status and action, with no breadcrumb", () => {
    render(
      <RecordHeader
        title="Hauwa Sani"
        status={<StatusChip status="active" />}
        primary={<button>Save</button>}
      >
        <p>Route</p>
      </RecordHeader>,
    );
    expect(screen.queryByRole("navigation", { name: "Back" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Hauwa Sani" })).toBeVisible();
    // The normal state is grey words, not a green chip.
    expect(screen.getByText("Active")).toHaveAttribute("data-tone", "quiet");
    expect(screen.getByText("Route")).toBeVisible();
  });
});

describe("chips", () => {
  it("names each status and department plainly", () => {
    render(
      <>
        <StatusChip status="suspended" />
        <StatusChip status="disabled" />
        <StatusChip status="odd" />
        <DepartmentNames departments={["super_admin", "unknown", "finance"]} />
        <DepartmentNames departments={null} />
      </>,
    );
    expect(screen.getByText("Suspended")).toHaveAttribute("data-tone", "red");
    expect(screen.getByText("Turned off")).not.toHaveAttribute("data-tone");
    expect(screen.getByText("Unknown")).toBeVisible();
    // Departments are plain words, in one line.
    expect(screen.getByText("Super Admin, Finance")).not.toHaveClass("staff-chip");
    expect(screen.queryByText("unknown")).toBeNull();
    expect(screen.getByText("No department")).toBeVisible();
  });
});

describe("toast", () => {
  function Trigger() {
    const toast = useToast();
    return (
      <>
        <button onClick={() => toast("Departments changed.")}>Plain</button>
        <button onClick={() => toast("Staff added.", { href: "/admin/x", linkLabel: "View" })}>
          Linked
        </button>
      </>
    );
  }

  it("announces in one polite live region, keeps three and clears after six seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      );
      const region = screen.getByRole("status");
      expect(region).toHaveAttribute("aria-live", "polite");
      for (let i = 0; i < 3; i++) await user.click(screen.getByRole("button", { name: "Plain" }));
      await user.click(screen.getByRole("button", { name: "Linked" }));
      expect(within(region).getAllByText(/changed|added/)).toHaveLength(3);
      await user.click(within(region).getByRole("link", { name: "View" }));
      expect(within(region).queryByText("Staff added.")).toBeNull();
      act(() => vi.advanceTimersByTime(6000));
      expect(region).toBeEmptyDOMElement();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("table notes and page buttons", () => {
  it("puts each fact on a line of its own under the cell, leaving empty ones out", () => {
    render(
      <DataTable
        caption="Jobs"
        rows={[{ name: "Ada" }, { name: "Bola" }]}
        rowKey={(row) => row.name}
        empty={null}
        stack="rows"
        columns={[
          { key: "driver", header: "Driver", cell: (row) => row.name },
          {
            key: "status",
            header: "Status",
            phone: "amount",
            cell: () => "Accepted",
            notes: (row) =>
              row.name === "Ada" ? ["Fit by Mon 28 Dec, 14:05", null, "Photos not approved"] : [],
          },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole("row").slice(1);
    const cell = within(first!).getAllByRole("cell")[1]!;
    expect(cell).toHaveAttribute("data-notes");
    expect(
      Array.from(cell.querySelectorAll(".staff-cell-notes > .staff-sub")).map(
        (line) => line.textContent,
      ),
    ).toEqual(["Fit by Mon 28 Dec, 14:05", "Photos not approved"]);
    expect(within(second!).getAllByRole("cell")[1]).not.toHaveAttribute("data-notes");
  });

  it("keeps the page buttons in line with the rows above them", () => {
    render(<ListFoot total={60} limit={25} offset={0} hrefFor={(next) => `/x?offset=${next}`} />);
    expect(screen.getByRole("link", { name: /Next/ }).closest(".staff-pager")).not.toBeNull();
  });
});
