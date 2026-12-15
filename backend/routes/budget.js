const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const httpError = require("../utils/httpError");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Budget = require("../models/Budget");

function checkId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

// GET /api/events/:eventId/budget
router.get(
  "/:eventId/budget",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");
    const { budget, expenses, summary } = await Budget.getBudgetWithSummary(
      req.params.eventId
    );
    res.json({ budget, expenses, summary });
  }
);

// PUT /api/events/:eventId/budget
router.put(
  "/:eventId/budget",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const { totalBudget, currency } = req.body || {};
    if (totalBudget === undefined || totalBudget === null)
      throw httpError(400, "totalBudget is required");
    if (typeof totalBudget !== "number")
      throw httpError(400, "totalBudget must be a number");
    if (totalBudget < 0)
      throw httpError(400, "totalBudget must be >= 0");

    const currencyVal = currency && currency.length === 3 ? currency : "NPR";

    const { rows: budgetRows } = await db.query(
      "UPDATE event_budgets SET total_budget = $1, currency = $2, updated_at = now() WHERE event_id = $3 RETURNING *",
      [totalBudget, currencyVal, req.params.eventId]
    );

    if (budgetRows.length === 0) {
      // Create if not exists
      await db.query(
        "INSERT INTO event_budgets (event_id, total_budget, currency, updated_at) VALUES ($1, $2, $3, now())",
        [req.params.eventId, totalBudget, currencyVal]
      );
    }

    const budget = fromBudgetRow(rows[0]);
    const summary = await Budget.getBudgetWithSummary(req.params.eventId);
    res.json({ budget, summary });
  }
);

// POST /api/events/:eventId/expenses
router.post(
  "/:eventId/expenses",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const {
      category,
      description,
      vendor,
      amount,
      expenseDate,
      status,
    } = req.body || {};

    // Validate required fields
    if (
      !category ||
      !["VENUE", "CATERING", "MARKETING", "EQUIPMENT", "TRANSPORT", "STAFF", "PRINTING", "OTHER"].includes(
        category
      )
    )
      throw httpError(400, "Category must be one of: VENUE, CATERING, MARKETING, EQUIPMENT, TRANSPORT, STAFF, PRINTING, OTHER");

    if (!description || description.trim().length === 0)
      throw httpError(400, "Description is required");
    if (description.trim().length > 200)
      throw httpError(400, "Description must be at most 200 characters");

    if (amount === undefined || amount === null || amount <= 0)
      throw httpError(400, "Amount must be greater than 0");

    const categoryVal = category;
    const vendorVal = vendor || null;
    const amountVal = Number(amount);
    const expenseDateVal = expenseDate || new Date().toISOString().split("T")[0];
    const statusVal = status || "PLANNED";

    // Validate expense date format
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(expenseDateVal))
      throw httpError(400, "expenseDate must be YYYY-MM-DD format");

    // Validate status
    if (
      !["PLANNED", "PAID"].includes(statusVal)
    )
      throw httpError(400, "Status must be one of: PLANNED, PAID");

    const { rows: expenseRows } = await db.query(
      "INSERT INTO event_expenses (event_id, category, description, vendor, amount, expense_date, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING *",
      [req.params.eventId, categoryVal, description.trim(), vendorVal, amountVal, expenseDateVal, statusVal]
    );

    const expense = {
      id: expenseRows[0].id,
      eventId: expenseRows[0].event_id,
      category: expenseRows[0].category,
      description: expenseRows[0].description,
      vendor: expenseRows[0].vendor,
      amount: expenseRows[0].amount,
      expenseDate: expenseRows[0].expense_date,
      status: expenseRows[0].status,
      createdAt: expenseRows[0].created_at,
    };

    res.status(201).json({ expense });
  }
);

// PATCH /api/events/:eventId/expenses/:expenseId
router.patch(
  "/:eventId/expenses/:expenseId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const { expenseId } = req.params;
    const {
      category,
      description,
      vendor,
      amount,
      expenseDate,
      status,
    } = req.body || {};

    const updateData = {};
    if (category && ["VENUE", "CATERING", "MARKETING", "EQUIPMENT", "TRANSPORT", "STAFF", "PRINTING", "OTHER"].includes(category))
      updateData.category = category;
    if (description !== undefined) {
      updateData.description = description || "";
      if (updateData.description.length > 200)
        throw httpError(400, "Description must be at most 200 characters");
    }
    if (vendor !== undefined) updateData.vendor = vendor || null;
    if (amount !== undefined) {
      if (amount <= 0) throw httpError(400, "Amount must be greater than 0");
      updateData.amount = Number(amount);
    }
    if (expenseDate !== undefined) {
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      if (!dateRegex.test(expenseDate))
        throw httpError(400, "expenseDate must be YYYY-MM-DD format");
      updateData.expense_date = expenseDate;
    }
    if (status !== undefined) {
      if (!["PLANNED", "PAID"].includes(status))
        throw httpError(400, "Status must be one of: PLANNED, PAID");
      updateData.status = status;
    }

    // Build dynamic SET clause for PostgreSQL
    const setClauses = [];
    const setValues = [];
    let paramIndex = 1;

    if (updateData.category !== undefined) {
      setClauses.push(`category = $${paramIndex}`);
      setValues.push(updateData.category);
      paramIndex++;
    }
    if (updateData.description !== undefined) {
      setClauses.push(`description = $${paramIndex}`);
      setValues.push(updateData.description);
      paramIndex++;
    }
    if (updateData.vendor !== undefined) {
      setClauses.push(`vendor = $${paramIndex}`);
      setValues.push(updateData.vendor);
      paramIndex++;
    }
    if (updateData.amount !== undefined) {
      setClauses.push(`amount = $${paramIndex}`);
      setValues.push(updateData.amount);
      paramIndex++;
    }
    if (updateData.expense_date !== undefined) {
      setClauses.push(`expense_date = $${paramIndex}`);
      setValues.push(updateData.expense_date);
      paramIndex++;
    }
    if (updateData.status !== undefined) {
      setClauses.push(`status = $${paramIndex}`);
      setValues.push(updateData.status);
      paramIndex++;
    }

    setValues.push(expenseId);

    const { rows: updatedRows } = await db.query(
      `UPDATE event_expenses SET ${setClauses.join(", ")} WHERE id = $${paramIndex} RETURNING *`,
      setValues
    );

    if (updatedRows.length === 0)
      throw httpError(404, "Expense not found");

    const expense = {
      id: updatedRows[0].id,
      eventId: updatedRows[0].event_id,
      category: updatedRows[0].category,
      description: updatedRows[0].description,
      vendor: updatedRows[0].vendor,
      amount: updatedRows[0].amount,
      expenseDate: updatedRows[0].expense_date,
      status: updatedRows[0].status,
      createdAt: updatedRows[0].created_at,
    };

    res.json({ expense });
  }
);

// DELETE /api/events/:eventId/expenses/:expenseId
router.delete(
  "/:eventId/expenses/:expenseId",
  verifyToken,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  async (req, res) => {
    checkId(req);
    const event = await Event.findById(req.params.eventId);
    if (!event) throw httpError(404, "Event not found");
    if (event.status === "CANCELLED")
      throw httpError(409, "Event is cancelled");

    const { expenseId } = req.params;
    const deleted = await Budget.deleteExpense(expenseId);
    if (!deleted) throw httpError(404, "Expense not found");
    res.status(204).end();
  }
);

module.exports = router;