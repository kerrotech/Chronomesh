#!/usr/bin/env python3
"""Fetch recent Freshservice tickets and export to CSV."""

import requests
import csv
import json
import time
from datetime import datetime
from typing import List, Dict, Any

# Configuration
API_KEY = "VBrhSjBF41BNLXBqlCUd"
DOMAIN = "https://atlanticcountyinstituteofthelpdesk.freshservice.com"
API_ENDPOINT = f"{DOMAIN}/api/v2/tickets"
OUTPUT_FILE = "freshservice_tickets.csv"
TICKET_LIMIT = 10
KEYWORDS = ["CB-Exchange", "CB-Replacement"]


def fetch_tickets() -> List[Dict[str, Any]]:
    """Fetch tickets matching keywords with minimal API calls."""
    headers = {
        "Accept": "application/json"
    }

    matched_tickets = []
    page = 1
    batch_size = 100  # Fetch 100 tickets per API call

    try:
        while len(matched_tickets) < TICKET_LIMIT:
            params = {
                "per_page": batch_size,
                "page": page,
                "order_by": "created_at",
                "order_type": "desc"
            }

            response = requests.get(
                API_ENDPOINT,
                params=params,
                headers=headers,
                auth=(API_KEY, "")
            )
            response.raise_for_status()
            data = response.json()
            tickets = data.get("tickets", [])

            if not tickets:
                break

            print(f"API Call {page}: Fetched {len(tickets)} tickets")

            # Filter tickets by keyword (case-insensitive)
            for ticket in tickets:
                subject = ticket.get("subject", "").upper()
                if any(keyword.upper() in subject for keyword in KEYWORDS):
                    matched_tickets.append(ticket)
                    if len(matched_tickets) >= TICKET_LIMIT:
                        break

            page += 1

        return matched_tickets[:TICKET_LIMIT]

    except requests.exceptions.RequestException as e:
        print(f"Error fetching tickets: {e}")
        return []


def fetch_requested_items(ticket_id: int, max_retries: int = 3) -> List[Dict[str, Any]]:
    """Fetch requested items for a specific ticket with retry logic."""
    headers = {
        "Accept": "application/json"
    }

    url = f"{API_ENDPOINT}/{ticket_id}/requested_items"

    for attempt in range(max_retries):
        try:
            time.sleep(1.0)  # Rate limit: 1.0s between requests
            response = requests.get(
                url,
                headers=headers,
                auth=(API_KEY, "")
            )
            response.raise_for_status()
            data = response.json()
            return data.get("requested_items", [])
        except requests.exceptions.HTTPError as e:
            if e.response.status_code == 429 and attempt < max_retries - 1:
                wait_time = 2 ** attempt  # Exponential backoff: 1s, 2s, 4s
                print(f"Rate limited. Waiting {wait_time}s before retry...")
                time.sleep(wait_time)
            else:
                return []
        except requests.exceptions.RequestException:
            return []


def extract_custom_fields(requested_items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Extract and parse custom_fields from requested items."""
    result = {}

    if not requested_items:
        return result

    item = requested_items[0]  # Get first item
    custom_fields_str = item.get("custom_fields", "{}")

    try:
        if isinstance(custom_fields_str, str):
            custom_fields = json.loads(custom_fields_str)
        else:
            custom_fields = custom_fields_str

        # Extract only the fields we need
        fields_to_extract = ["student_id", "issue", "part", "brief_description_of_issue", "asset_tag"]
        for field in fields_to_extract:
            result[field] = custom_fields.get(field, "")
    except (json.JSONDecodeError, TypeError):
        # If parsing fails, leave fields empty
        pass

    return result


def extract_fields(tickets: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Extract relevant fields from ticket data including requested items."""
    extracted = []
    for idx, ticket in enumerate(tickets):
        print(f"Processing ticket {idx + 1}/{len(tickets)} - fetching requested items...")

        ticket_id = ticket.get("id")
        requested_items = fetch_requested_items(ticket_id)
        custom_fields_data = extract_custom_fields(requested_items)

        row = {
            "ID": ticket_id,
            "Status": ticket.get("status"),
            "Created At": ticket.get("created_at"),
            "student_id": custom_fields_data.get("student_id", ""),
            "issue": custom_fields_data.get("issue", ""),
            "part": custom_fields_data.get("part", ""),
            "brief_description_of_issue": custom_fields_data.get("brief_description_of_issue", ""),
            "asset_tag": custom_fields_data.get("asset_tag", "")
        }

        extracted.append(row)

    return extracted


def export_to_csv(tickets: List[Dict[str, Any]]) -> None:
    """Export tickets to CSV file."""
    if not tickets:
        print("No tickets to export.")
        return

    fieldnames = ["ID", "Status", "Created At", "student_id", "issue", "part", "brief_description_of_issue", "asset_tag"]

    try:
        with open(OUTPUT_FILE, "w", newline="", encoding="utf-8") as csvfile:
            writer = csv.DictWriter(csvfile, fieldnames=fieldnames, restval="")
            writer.writeheader()
            writer.writerows(tickets)
        print(f"[OK] Exported {len(tickets)} tickets to {OUTPUT_FILE}")
    except IOError as e:
        print(f"Error writing CSV file: {e}")


def main() -> None:
    """Main function."""
    print(f"Searching for tickets matching: {KEYWORDS}")
    tickets = fetch_tickets()

    if not tickets:
        print("No matching tickets found.")
        return

    print(f"[OK] Found {len(tickets)} matching tickets")
    extracted = extract_fields(tickets)
    export_to_csv(extracted)


if __name__ == "__main__":
    main()
