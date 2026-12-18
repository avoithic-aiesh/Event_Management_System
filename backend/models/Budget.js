const db = require("../config/db");

const EXPENSE_CATEGORIES = [
  "VENUE",
  "CATERING",
  "MARKETING",
  "EQUIPMENT",
  "TRANSPORT",
  "STAFF",
  "PRINTING",
  "OTHER",
];
const EXPENSE_STATUSES = ["PLANNED", "PAID", "VOID"];

function fromBudgetRow(row) {
  if (!row) return null;
  return {
    eventId: row.event_id,
    totalBudget: Number(row.total_budget),
    currency: row.currency,
    updatedAt: row.updated_at,
  };
}

function fromExpenseRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    eventId: row.event_id,
    category: row.category,
    description: row.description,
    vendor: row.vendor ?? null,
    amount: Number(row.amount),
    expenseDate: row.expense_date,
    status: row.status,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function upsertBudget(eventId, { totalBudget, currency = "NPR" }) {
  const { rows } = await db.query(
    `INSERT INTO event_budgets (event_id, total_budget, currency, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (event_id) DO UPDATE
       SET total_budget = EXCLUDED.total_budget,
           currency = EXCLUDED.currency,
           updated_at = now()
     RETURNING *`,
    [eventId, totalBudget, currency]
  );
  return fromBudgetRow(rows[0]);
}

async function getBudgetWithSummary(eventId) {
  const [budgetRes, expensesRes, totalsRes, categoryRes] = await Promise.all([
    db.query("SELECT * FROM event_budgets WHERE event_id = $1", [eventId]),
    db.query(
      "SELECT * FROM event_expenses WHERE event_id = $1 ORDER BY expense_date DESC, created_at DESC",
      [eventId]
    ),
    db.query(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'PAID' THEN amount ELSE 0 END), 0) AS total_paid,
         COALESCE(SUM(CASE WHEN status = 'PLANNED' THEN amount ELSE 0 END), 0) AS total_planned
       FROM event_expenses
       WHERE event_id = $1 AND status <> 'VOID'`,
      [eventId]
    ),
    db.query(
      `SELECT
         category,
         COALESCE(SUM(CASE WHEN status = 'PAID' THEN amount ELSE 0 END), 0) AS paid,
         COALESCE(SUM(CASE WHEN status = 'PLANNED' THEN amount ELSE 0 END), 0) AS planned
       FROM event_expenses
       WHERE event_id = $1 AND status <> 'VOID'
       GROUP BY category
       ORDER BY category ASC`,
      [eventId]
    ),
  ]);

  const budget = budgetRes.rows[0]
    ? fromBudgetRow(budgetRes.rows[0])
    : { eventId, totalBudget: 0, currency: "NPR", updatedAt: null };

  const expenses = expensesRes.rows.map(fromExpenseRow);
  const totalBudget = Number(budget.totalBudget);
  const totalPaid = Number(totalsRes.rows[0].total_paid);
  const totalPlanned = Number(totalsRes.rows[0].total_planned);
  const remaining = Math.round((totalBudget - totalPaid) * 100) / 100;
  const percentUsed =
    totalBudget > 0 ? Math.round((totalPaid / totalBudget) * 1000) / 10 : 0;
  const overBudget = totalBudget > 0 && totalPaid > totalBudget;

  const byCategory = categoryRes.rows.map((row) => ({
    category: row.category,
    paid: Number(row.paid),
    planned: Number(row.planned),
  }));

  const summary = {
    currency: budget.currency,
    totalBudget,
    totalPaid,
    totalPlanned,
    remaining,
    percentUsed,
    overBudget,
    byCategory,
  };

  return { budget, expenses, summary };
}

async function findExpenseById(expenseId, eventId) {
  const { rows } = await db.query(
    "SELECT * FROM event_expenses WHERE id = $1 AND event_id = $2",
    [expenseId, eventId]
  );
  return fromExpenseRow(rows[0]);
}

async function createExpense({
  eventId,
  category,
  description,
  vendor = null,
  amount,
  expenseDate,
  status = "PLANNED",
  createdBy = null,
}) {
  const { rows } = await db.query(
    `INSERT INTO event_expenses
       (event_id, category, description, vendor, amount, expense_date, status, created_by)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), $7, $8)
     RETURNING *`,
    [eventId, category, description, vendor, amount, expenseDate ?? null, status, createdBy]
  );
  return fromExpenseRow(rows[0]);
}

const UPDATABLE_EXPENSE = {
  category: "category",
  description: "description",
  vendor: "vendor",
  amount: "amount",
  expenseDate: "expense_date",
  status: "status",
};

async function updateExpense(expenseId, eventId, changes) {
  const keys = Object.keys(changes).filter((k) => k in UPDATABLE_EXPENSE);
  if (keys.length === 0) return findExpenseById(expenseId, eventId);

  const sets = keys.map((k, i) => `${UPDATABLE_EXPENSE[k]} = $${i + 3}`);
  sets.push("updated_at = now()");

  const { rows } = await db.query(
    `UPDATE event_expenses SET ${sets.join(", ")} WHERE id = $1 AND event_id = $2 RETURNING *`,
    [expenseId, eventId, ...keys.map((k) => changes[k])]
  );
  return fromExpenseRow(rows[0]);
}

module.exports = {
  EXPENSE_CATEGORIES,
  EXPENSE_STATUSES,
  upsertBudget,
  getBudgetWithSummary,
  findExpenseById,
  createExpense,
  updateExpense,
};
