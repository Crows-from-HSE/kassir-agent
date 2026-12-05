#!/usr/bin/env bash
# Проверка полного цикла Catalog API на локальном стенде (порт 8010).
set -e
T="Authorization: Bearer demo-token"
U="http://127.0.0.1:8010/catalog/v1"
D=$(python3 -c "import datetime; print(datetime.date.today() + datetime.timedelta(days=1))")  # завтра: не зависит от времени запуска
J="python3 -m json.tool"

echo "=== quote (спа завтра 15:00 x2 + чай) ==="
QT=$(curl -s -X POST -H "$T" -H "Content-Type: application/json" \
  -d "{\"items\":[{\"product_id\":\"spa-ritual\",\"variant_id\":\"spa-60\",\"quantity\":2,\"starts_at\":\"${D}T15:00:00+03:00\"},{\"product_id\":\"tea-ceremony-plus\",\"quantity\":1}]}" \
  "$U/merchants/park-hotel/quotes")
echo "$QT" | $J
QID=$(echo "$QT" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

echo "=== hold по $QID ==="
HT=$(curl -s -X POST -H "$T" -H "Content-Type: application/json" -d "{\"quote_id\":\"$QID\"}" "$U/merchants/park-hotel/holds")
echo "$HT"
HID=$(echo "$HT" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

echo "=== повторный hold по тому же quote -> 409 ==="
curl -s -X POST -H "$T" -H "Content-Type: application/json" -d "{\"quote_id\":\"$QID\"}" "$U/merchants/park-hotel/holds"; echo

echo "=== booking ==="
BT=$(curl -s -X POST -H "$T" -H "Content-Type: application/json" \
  -d "{\"hold_id\":\"$HID\",\"order_id\":\"ord_demo_1\",\"payment_id\":\"pay_demo_1\",\"guest\":{\"name\":\"Артём\",\"room\":\"214\"}}" \
  "$U/merchants/park-hotel/bookings")
echo "$BT" | $J
BID=$(echo "$BT" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

echo "=== идемпотентность booking по order_id ==="
curl -s -X POST -H "$T" -H "Content-Type: application/json" \
  -d "{\"hold_id\":\"$HID\",\"order_id\":\"ord_demo_1\",\"payment_id\":\"pay_demo_1\",\"guest\":{\"name\":\"Артём\"}}" \
  "$U/merchants/park-hotel/bookings" | python3 -c "import json,sys; print('same booking id:', json.load(sys.stdin)['id'] == '$BID')"

echo "=== cancellation terms ==="
curl -s -H "$T" "$U/merchants/park-hotel/bookings/$BID/cancellation" | $J

echo "=== cancel booking ==="
curl -s -X POST -H "$T" -H "Content-Type: application/json" -d '{"reason":"Планы поменялись"}' \
  "$U/merchants/park-hotel/bookings/$BID/cancel" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['status'], d.get('refund_amount'))"

echo "=== повторный cancel -> та же отменённая бронь ==="
curl -s -X POST -H "$T" -H "Content-Type: application/json" -d '{}' \
  "$U/merchants/park-hotel/bookings/$BID/cancel" | python3 -c "import json,sys; print(json.load(sys.stdin)['status'])"

echo "=== 404 на несуществующую позицию ==="
curl -s -H "$T" "$U/merchants/park-hotel/products/nope"; echo

echo "=== quote с недоступной позицией -> 409 unavailable ==="
curl -s -X POST -H "$T" -H "Content-Type: application/json" \
  -d "{\"items\":[{\"product_id\":\"spa-ritual\",\"variant_id\":\"spa-60\",\"quantity\":2,\"starts_at\":\"${D}T14:00:00+03:00\"}]}" \
  "$U/merchants/park-hotel/quotes" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d.get('code'), '|', d.get('message'))"
