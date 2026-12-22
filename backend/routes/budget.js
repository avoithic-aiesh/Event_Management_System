const express = require("express");
const router = express.Router();
const { verifyToken, authorizeRoles } = require("../middleware/auth");
const { assertEventInOrg } = require("../middleware/orgAccess");
const { ADMIN_ROLES } = require("../config/roles");
const httpError = require("../utils/httpError");
const Budget = require("../models/Budget");
const Event = require("../models/Event");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const adminOnly = [verifyToken, authorizeRoles(...ADMIN_ROLES)];

function checkEventId(req) {
  if (!UUID_RE.test(req.params.eventId)) throw httpError(400, "Invalid event id");
}

function checkExpenseId(req) {
  if (!UUID_RE.test(req.params.expenseId)) throw httpError(400, "Invalid expense id");
}

// GET /api/events/:eventId/budget
router.get("/:eventId/budget", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);

  const { budget, expenses, summary } = await Budget.getBudgetWithSummary(req.params.eventId);
  res.json({ budget, expenses, summary });
});

// PUT /api/events/:eventId/budget
router.put("/:eventId/budget", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const { totalBudget, currency } = req.body || {};
  if (totalBudget === undefined || totalBudget === null) {
    throw httpError(400, "totalBudget is required");
  }
  if (typeof totalBudget !== "number" || !Number.isFinite(totalBudget)) {
    throw httpError(400, "totalBudget must be a number");
  }
  if (totalBudget < 0) {
    throw httpError(400, "totalBudget must be >= 0");
  }

  let currencyVal = "NPR";
  if (currency !== undefined) {
    if (typeof currency !== "string" || currency.trim().length !== 3) {
      throw httpError(400, "currency must be a 3-letter code");
    }
    currencyVal = currency.trim().toUpperCase();
  }

  const budget = await Budget.upsertBudget(req.params.eventId, {
    totalBudget,
    currency: currencyVal,
  });
  const { summary } = await Budget.getBudgetWithSummary(req.params.eventId);
  res.json({ budget, summary });
});

// POST /api/events/:eventId/expenses
router.post("/:eventId/expenses", ...adminOnly, async (req, res) => {
  checkEventId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const { category, description, vendor, amount, expenseDate, status } = req.body || {};

  if (!Budget.EXPENSE_CATEGORIES.includes(category)) {
    throw httpError(400, `Category must be one of: ${Budget.EXPENSE_CATEGORIES.join(", ")}`);
  }
  if (typeof description !== "string" || description.trim().length === 0) {
    throw httpError(400, "Description is required");
  }
  if (description.trim().length > 200) {
    throw httpError(400, "Description must be at most 200 characters");
  }
  if (vendor !== undefined && vendor !== null && (typeof vendor !== "string" || vendor.trim().length > 120)) {
    throw httpError(400, "Vendor must be at most 120 characters");
  }

  const amountVal = Number(amount);
  if (amount === undefined || amount === null || !Number.isFinite(amountVal) || amountVal <= 0) {
    throw httpError(400, "Amount must be greater than 0");
  }

  let expenseDateVal = null;
  if (expenseDate !== undefined && expenseDate !== null && expenseDate !== "") {
    if (typeof expenseDate !== "string" || !DATE_RE.test(expenseDate)) {
      throw httpError(400, "expenseDate must be YYYY-MM-DD format");
    }
    expenseDateVal = expenseDate;
  }

  const statusVal = status === undefined ? "PLANNED" : status;
  if (!Budget.EXPENSE_STATUSES.includes(statusVal)) {
    throw httpError(400, `Status must be one of: ${Budget.EXPENSE_STATUSES.join(", ")}`);
  }

  const expense = await Budget.createExpense({
    eventId: req.params.eventId,
    category,
    description: description.trim(),
    vendor: typeof vendor === "string" && vendor.trim() ? vendor.trim() : null,
    amount: amountVal,
    expenseDate: expenseDateVal,
    status: statusVal,
    createdBy: req.user.id,
  });

  res.status(201).json({ expense });
});

// PATCH /api/events/:eventId/expenses/:expenseId
router.patch("/:eventId/expenses/:expenseId", ...adminOnly, async (req, res) => {
  checkEventId(req);
  checkExpenseId(req);

  const event = await Event.findById(req.params.eventId);
  if (!event) throw httpError(404, "Event not found");
  assertEventInOrg(event, req.user);
  if (event.status === "CANCELLED") throw httpError(409, "Event is cancelled");

  const existing = await Budget.findExpenseById(req.params.expenseId, req.params.eventId);
  if (!existing) throw httpError(404, "Expense not found");

  const { category, description, vendor, amount, expenseDate, status } = req.body || {};
  const changes = {};

  if (category !== undefined) {
    if (!Budget.EXPENSE_CATEGORIES.includes(category)) {
      throw httpError(400, `Category must be one of: ${Budget.EXPENSE_CATEGORIES.join(", ")}`);
    }
    changes.category = category;
  }
  if (description !== undefined) {
    if (typeof description !== "string" || description.trim().length === 0) {
      throw httpError(400, "Description cannot be empty");
    }
    if (description.trim().length > 200) {
      throw httpError(400, "Description must be at most 200 characters");
    }
    changes.description = description.trim();
  }
  if (vendor !== undefined) {
    if (vendor !== null && (typeof vendor !== "string" || vendor.trim().length > 120)) {
      throw httpError(400, "Vendor must be at most 120 characters");
    }
    changes.vendor = typeof vendor === "string" && vendor.trim() ? vendor.trim() : null;
  }
  if (amount !== undefined) {
    const amountVal = Number(amount);
    if (!Number.isFinite(amountVal) || amountVal <= 0) {
      throw httpError(400, "Amount must be greater than 0");
    }
    changes.amount = amountVal;
  }
  if (expenseDate !== undefined) {
    if (typeof expenseDate !== "string" || !DATE_RE.test(expenseDate)) {
      throw httpError(400, "expenseDate must be YYYY-MM-DD format");
    }
    changes.expenseDate = expenseDate;
  }
  if (status !== undefined) {
    if (!Budget.EXPENSE_STATUSES.includes(status)) {
      throw httpError(400, `Status must be one of: ${Budget.EXPENSE_STATUSES.join(", ")}`);
    }
    changes.status = status;
  }

  const expense = await Budget.updateExpense(req.params.expenseId, req.params.eventId, changes);
  if (!expense) throw httpError(404, "Expense not found");

  res.json({ expense });
});

module.exports = router;
