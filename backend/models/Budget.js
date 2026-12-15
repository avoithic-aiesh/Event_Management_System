const db = require('../config/db');

function fromBudgetRow(row) {
  if (!row) return null;
  return {
    eventId: row.event_id,
    totalBudget: row.total_budget,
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
    vendor: row.vendor,
    amount: row.amount,
    expenseDate: row.expense_date,
    status: row.status,
    createdAt: row.created_at,
  };
}

async function getBudgetWithSummary(eventId) {
  // Get budget
  const { rows: budgetRows } = await db.query(
    "SELECT * FROM event_budgets WHERE event_id = $1",
    [eventId]
  );
  const budget = budgetRows.length > 0
    ? fromBudgetRow(budgetRows[0])
    : { eventId, totalBudget: 0, currency: "NPR", updatedAt: null };

  // Get expenses
  const { rows: expenseRows } = await db.query(
    "SELECT * FROM event_expenses WHERE event_id = $1",
    [eventId]
  );
  const expenses = expenseRows.map(fromExpenseRow);

  // Calculate summary
  const totalPaid = expenses
    .filter((e) => e.status === "PAID")
    .reduce((sum, e) => sum + e.amount, 0);
  const totalPlanned = expenses.reduce((sum, e) => sum + e.amount, 0);
  const remaining = (budget.totalBudget || 0) - totalPaid;
  const percentUsed =
    budget.totalBudget > 0 ? Math.round((totalPaid / budget.totalBudget) * 10) / 10 : 0;
  const overBudget = totalPaid > budget.totalBudget && budget.totalBudget > 0;

  const byCategory = {};
  expenses.forEach((e) => {
    if (!byCategory[e.category]) byCategory[e.category] = { paid: 0, planned: 0 };
    if (e.status === "PAID") byCategory[e.category].paid += e.amount;
    byCategory[e.category].planned += e.amount;
  });

  const byCategoryArray = Object.entries(byCategory).map(
    ([category, { paid, planned }]) => ({
      category,
      paid: Math.round(paid * 100) / 100,
      planned: Math.round(planned * 100) / 100,
    })
  );

  const summary = {
    totalBudget: budget.totalBudget,
    totalPaid,
    totalPlanned,
    remaining,
    percentUsed: Math.max(0, Math.min(100, percentUsed)),
    overBudget,
    byCategory: byCategoryArray,
  };

  return { budget, expenses, summary };
}

async function createExpense({ eventId, category, description, vendor, amount, expenseDate, status }) {
  const { rows } = await db.query(
    "INSERT INTO event_expenses (event_id, category, description, vendor, amount, expense_date, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING *",
    [eventId, category, description, vendor || null, amount, expenseDate || null, status || "PLANNED"]
  );
  return fromExpenseRow(rows[0]);
}

async function updateExpense(expenseId, changes) {
  const fields = [];
  const params = [expenseId];
  let p = 2;

  if (changes.category !== undefined) {
    fields.push("category = $" + p);
    params.push(changes.category);
    p++;
  }
  if (changes.description !== undefined) {
    fields.push("description = $" + p);
    params.push(changes.description);
    p++;
  }
  if (changes.vendor !== undefined) {
    fields.push("vendor = $" + p);
    params.push(changes.vendor);
    p++;
  }
  if (changes.amount !== undefined) {
    fields.push("amount = $" + p);
    params.push(changes.amount);
    p++;
  }
  if (changes.expenseDate !== undefined) {
    fields.push("expense_date = $" + p);
    params.push(changes.expenseDate);
    p++;
  }
  if (changes.status !== undefined) {
    fields.push("status = $" + p);
    params.push(changes.status);
    p++;
  }

  const sql = "UPDATE event_expenses SET " + fields.join(", ") + " WHERE id = $1 RETURNING *";
  const { rows } = await db.query(sql, params);
  return fromExpenseRow(rows[0]);
}

async function deleteExpense(expenseId) {
  const { rowCount } = await db.query("DELETE FROM event_expenses WHERE id = $1", [expenseId]);
  return rowCount > 0;
}

module.exports = { getBudgetWithSummary, createExpense, updateExpense, deleteExpense };