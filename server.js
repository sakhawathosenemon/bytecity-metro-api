const express = require("express");

const app = express();
const PORT = process.env.PORT || 3000;

app.use((req, res, next) => {
  express.json()(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        error: {
          code: "INVALID_JSON",
          message: "Request body is not valid JSON"
        }
      });
    }
    res.type("application/json");
    next();
  });
});

const cards = new Map();
const ridesByCard = new Map();

let cardSeq = 0;
let rideSeq = 0;
let totalRides = 0;
let totalFareCollected = 0;

function errorResponse(res, status, code, message) {
  return res.status(status).json({
    error: { code, message }
  });
}

function isStrictInt(value) {
  return typeof value === "number" && Number.isInteger(value);
}

function parseStrictQueryInt(raw) {
  if (typeof raw !== "string") return null;
  if (!/^-?\d+$/.test(raw.trim())) return null;
  const num = Number(raw.trim());
  return Number.isSafeInteger(num) ? num : null;
}

function getCardOrNull(cardId) {
  return cards.get(cardId) || null;
}

app.get("/health", (req, res) => {
  return res.status(200).json({ status: "ok" });
});

app.post("/cards", (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(res, 400, "VALIDATION_ERROR", "Invalid request body");
  }

  if (typeof body.holder_name !== "string") {
    return errorResponse(res, 400, "VALIDATION_ERROR", "holder_name is required");
  }
  const trimmedName = body.holder_name.trim();
  if (trimmedName.length < 1 || trimmedName.length > 50) {
    return errorResponse(
      res,
      400,
      "VALIDATION_ERROR",
      "holder_name must be 1 to 50 characters after trimming"
    );
  }

  let cardType = "regular";
  if (body.type !== undefined) {
    if (body.type !== "regular" && body.type !== "student") {
      return errorResponse(
        res,
        400,
        "VALIDATION_ERROR",
        'type must be "regular" or "student"'
      );
    }
    cardType = body.type;
  }

  let initialBalance = 0;
  if (body.initial_balance !== undefined) {
    if (!isStrictInt(body.initial_balance) || body.initial_balance < 0 || body.initial_balance > 10000) {
      return errorResponse(
        res,
        400,
        "VALIDATION_ERROR",
        "initial_balance must be an integer between 0 and 10000"
      );
    }
    initialBalance = body.initial_balance;
  }

  cardSeq += 1;
  const cardId = `c_${cardSeq}`;
  const card = {
    card_id: cardId,
    holder_name: trimmedName,
    type: cardType,
    balance: initialBalance,
    status: "active"
  };

  cards.set(cardId, card);
  ridesByCard.set(cardId, []);

  return res.status(201).json(card);
});

app.get("/cards/:card_id", (req, res) => {
  const card = getCardOrNull(req.params.card_id);
  if (!card) {
    return errorResponse(res, 404, "NOT_FOUND", "card not found");
  }
  return res.status(200).json(card);
});

app.post("/cards/:card_id/topup", (req, res) => {
  const card = getCardOrNull(req.params.card_id);
  if (!card) {
    return errorResponse(res, 404, "NOT_FOUND", "card not found");
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(res, 400, "VALIDATION_ERROR", "amount is required");
  }

  if (!isStrictInt(body.amount) || body.amount < 1 || body.amount > 5000) {
    return errorResponse(
      res,
      400,
      "VALIDATION_ERROR",
      "amount must be an integer between 1 and 5000"
    );
  }

  if (card.status === "blocked") {
    return errorResponse(res, 403, "CARD_BLOCKED", "card is blocked");
  }

  if (card.balance + body.amount > 10000) {
    return errorResponse(
      res,
      422,
      "BALANCE_LIMIT_EXCEEDED",
      "balance cannot exceed 10000"
    );
  }

  card.balance += body.amount;
  return res.status(200).json(card);
});

app.post("/cards/:card_id/rides", (req, res) => {
  const card = getCardOrNull(req.params.card_id);
  if (!card) {
    return errorResponse(res, 404, "NOT_FOUND", "card not found");
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(
      res,
      400,
      "VALIDATION_ERROR",
      "from_zone and to_zone are required"
    );
  }

  const { from_zone, to_zone } = body;
  if (
    !isStrictInt(from_zone) ||
    from_zone < 1 ||
    from_zone > 5 ||
    !isStrictInt(to_zone) ||
    to_zone < 1 ||
    to_zone > 5
  ) {
    return errorResponse(
      res,
      400,
      "VALIDATION_ERROR",
      "from_zone and to_zone must be integers between 1 and 5"
    );
  }

  if (card.status === "blocked") {
    return errorResponse(res, 403, "CARD_BLOCKED", "card is blocked");
  }

  const zonesCrossed = Math.abs(from_zone - to_zone);
  const regularFare = 20 + 10 * zonesCrossed;
  const fare = card.type === "student" ? regularFare / 2 : regularFare;

  if (card.balance < fare) {
    return errorResponse(res, 402, "INSUFFICIENT_BALANCE", "insufficient balance");
  }

  card.balance -= fare;
  rideSeq += 1;
  const ride = {
    ride_id: `r_${rideSeq}`,
    card_id: card.card_id,
    from_zone,
    to_zone,
    fare,
    balance_after: card.balance
  };

  ridesByCard.get(card.card_id).unshift(ride);
  totalRides += 1;
  totalFareCollected += fare;

  return res.status(201).json(ride);
});

app.get("/cards/:card_id/rides", (req, res) => {
  const card = getCardOrNull(req.params.card_id);
  if (!card) {
    return errorResponse(res, 404, "NOT_FOUND", "card not found");
  }

  let limit = 10;
  if (req.query.limit !== undefined) {
    const parsedLimit = parseStrictQueryInt(req.query.limit);
    if (parsedLimit === null || parsedLimit < 1 || parsedLimit > 50) {
      return errorResponse(
        res,
        400,
        "VALIDATION_ERROR",
        "limit must be an integer between 1 and 50"
      );
    }
    limit = parsedLimit;
  }

  let offset = 0;
  if (req.query.offset !== undefined) {
    const parsedOffset = parseStrictQueryInt(req.query.offset);
    if (parsedOffset === null || parsedOffset < 0) {
      return errorResponse(
        res,
        400,
        "VALIDATION_ERROR",
        "offset must be an integer 0 or greater"
      );
    }
    offset = parsedOffset;
  }

  const allCardRides = ridesByCard.get(card.card_id) || [];
  const total = allCardRides.length;
  const pagedRides = offset >= total ? [] : allCardRides.slice(offset, offset + limit);

  return res.status(200).json({
    card_id: card.card_id,
    total,
    limit,
    offset,
    rides: pagedRides
  });
});

app.post("/cards/:card_id/block", (req, res) => {
  const card = getCardOrNull(req.params.card_id);
  if (!card) {
    return errorResponse(res, 404, "NOT_FOUND", "card not found");
  }

  card.status = "blocked";
  return res.status(200).json(card);
});

app.get("/stats", (req, res) => {
  let blockedCards = 0;
  for (const card of cards.values()) {
    if (card.status === "blocked") {
      blockedCards += 1;
    }
  }

  return res.status(200).json({
    total_cards: cards.size,
    blocked_cards: blockedCards,
    total_rides: totalRides,
    total_fare_collected: totalFareCollected
  });
});

app.use((req, res) => {
  return errorResponse(res, 404, "NOT_FOUND", "route not found");
});

app.listen(PORT, () => {
  console.log(`ByteCity Metro Card API running on port ${PORT}`);
});