#!/usr/bin/env bash
# Downloads the original public files the eval datasets are built from (git-ignored; ~65 MB).
# Then run: node scripts/prepare_data.mjs
set -euo pipefail
mkdir -p "$(dirname "$0")/../data/raw" && cd "$(dirname "$0")/../data/raw"
curl -fsSL -o owid-co2-data.csv https://raw.githubusercontent.com/owid/co2-data/master/owid-co2-data.csv
curl -fsSL -o yellow_tripdata_2024-01.parquet https://d37ci6vzurychx.cloudfront.net/trip-data/yellow_tripdata_2024-01.parquet
curl -fsSL -o taxi_zone_lookup.csv https://d37ci6vzurychx.cloudfront.net/misc/taxi_zone_lookup.csv
shasum -a 256 owid-co2-data.csv yellow_tripdata_2024-01.parquet taxi_zone_lookup.csv
