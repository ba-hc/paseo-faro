export async function listOrders(db) {
  return db.all("SELECT * FROM orders");
}
