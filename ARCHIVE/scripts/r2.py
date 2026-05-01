import csv
import requests
import time

# --- CONFIG ---
DOMAIN = "https://atlanticcountyinstituteofthelpdesk.freshservice.com"
API_KEY = "VBrhSjBF41BNLXBqlCUd"
auth = (API_KEY, "X")

def fetch_requested_item_data():
    # 1. Read Ticket IDs from Stage 1
    ticket_ids = []
    try:
        with open('ticket_ids.csv', mode='r') as file:
            reader = csv.DictReader(file)
            ticket_ids = [row['ticket_id'] for row in reader]
    except FileNotFoundError:
        print("Error: ticket_ids.csv not found. Please run Stage 1 first.")
        return

    all_item_rows = []
    unique_custom_keys = set()

    print(f"Processing {len(ticket_ids)} tickets for detailed item data...")

    for tid in ticket_ids:
        url = f"{DOMAIN}/api/v2/tickets/{tid}/requested_items"
        response = requests.get(url, auth=auth)
        
        if response.status_code == 200:
            items = response.json().get('requested_items', [])
            for item in items:
                # Map the standard fields from your documentation
                row = {
                    'Parent_Ticket_ID': tid,
                    'Created_At': item.get('created_at')
                }
                
                # Extract the 'custom_fields' dictionary specifically
                custom_fields = item.get('custom_fields', {})
                if custom_fields:
                    for key, value in custom_fields.items():
                        row[f"CF_{key}"] = value # Prefix to distinguish custom fields
                        unique_custom_keys.add(f"CF_{key}")
                
                all_item_rows.append(row)
        else:
            print(f"Failed to fetch items for Ticket #{tid}: {response.status_code}")
        
        time.sleep(0.1) # Protect API rate limits

    # 2. Write to CSV
    if not all_item_rows:
        print("No requested items were found in the provided tickets.")
        return

    # Build header: Static Fields + any dynamic Custom Fields found
    static_header = ['Parent_Ticket_ID', 'Created_At']
    full_header = static_header + sorted(list(unique_custom_keys))

    output_file = 'final_requested_items_report.csv'
    with open(output_file, mode='w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, fieldnames=full_header)
        writer.writeheader()
        for data_row in all_item_rows:
            writer.writerow(data_row)

    print(f"\nSuccess! Exported {len(all_item_rows)} requested items to {output_file}")

if __name__ == "__main__":
    fetch_requested_item_data()