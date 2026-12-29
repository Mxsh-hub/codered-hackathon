# Rapid Flow

Rapid Flow simulates grocery deliveries across five Bengaluru stores. Place an order, see which store and rider are assigned, and track the delivery on a street map.

## Run locally

Use Python 3.12 and Node.js 22. From the project root, install dependencies.

```sh
python -m pip install -r requirements.txt
npm --prefix frontend ci
```

Run each command in a separate terminal from the project root.

```sh
python -m uvicorn engine.core.service:app --port 8001
python -m uvicorn api.main:app --port 8000
npm --prefix frontend run dev -- --hostname 127.0.0.1 --port 3114
```

## Try the demo

Open [Rapid Flow](http://127.0.0.1:3114), [place an order](http://127.0.0.1:3114/order), or explore the [Control Tower](http://127.0.0.1:3114/ops).

To import 12 sample orders, open [For Business](http://127.0.0.1:3114/business), select **Use demo API**, then **Import data**.
